import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useContext, useLayoutEffect, useRef } from "react";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import * as platform from "../build-platform.ts";
import { FeedbackNotice } from "../controls/FeedbackNotice";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { accountPresence } from "../mattermost/account-presence.ts";
import { createWarmAuthorProfiles } from "../mattermost/account-profile-observations.ts";
import { ChannelsFrame, ConversationPaneVisible } from "./ChannelsFrame";
import { MessageAuthorAvatar } from "./MessageAuthorAvatar.tsx";
import { CodePreview, PublishedCodeReader } from "./PublishedCodeReader.tsx";
import {
  type MentionProfiles,
  PublishedMentionProfiles,
  PublishedMentionText,
} from "./PublishedMention.tsx";
import {
  PublishedReaderWindow,
  usePublishedReaderWindow,
} from "./PublishedReaderWindow.tsx";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { AvatarPresenceScope } from "./use-visible-avatar-presence.ts";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const labels = {
  navigation: "Channels",
  chooseTeam: "Switch team",
  account: "Alex's account",
  closeThread: "Close thread",
};
function frame() {
  return {
    labels,
    teamName: "Aurora",
    accountName: "Alex",
    emptyTitle: "Choose a channel",
    channel: { id: "general", title: "General" },
    page: "conversation" as const,
    navigation: (
      <button type="button" aria-current="page">
        General row
      </button>
    ),
    onNavigation: vi.fn(),
    onTeam: vi.fn(),
    onAccount: vi.fn(),
    children: (
      <>
        <input aria-label="Draft" />
        <button type="button">Open replies</button>
        <button type="button">Open another thread</button>
      </>
    ),
  };
}

function PresenceProbe({ label }: { label: string }) {
  const scope = useContext(AvatarPresenceScope);
  const target = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = target.current;
    if (node)
      node.dataset.covered = String(
        scope === false || scope.some((area) => area.contains(node)),
      );
  }, [scope]);
  return <span ref={target}>{label}</span>;
}

test("scopes author presence to reading areas that are visible", async () => {
  vi.stubGlobal("innerWidth", 1180);
  vi.stubGlobal("innerHeight", 840);
  let width = 700;
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("channels-conversation-body")
        ? new DOMRect(260, 100, width, 640)
        : new DOMRect();
    });
  const props = {
    ...frame(),
    navigation: <PresenceProbe label="Sidebar" />,
    children: <PresenceProbe label="Conversation" />,
  };
  const searchDrawer = {
    queryKey: "search",
    content: <PresenceProbe label="Results" />,
    collapse() {},
  };
  const modal = document.createElement("dialog");
  try {
    const view = render(
      <ChannelsFrame {...props} searchDrawer={searchDrawer} />,
    );
    expect(view.getByText("Conversation").dataset.covered).toBe("true");
    expect(view.getByText("Results").dataset.covered).toBe("false");
    expect(view.getByText("Sidebar").dataset.covered).toBe("false");
    width = 920;
    fireEvent(window, new Event("resize"));
    expect(view.getByText("Conversation").dataset.covered).toBe("false");
    await act(async () => {
      modal.open = true;
      document.body.append(modal);
    });
    expect(view.getByText("Conversation").dataset.covered).toBe("false");
    expect(view.getByText("Results").dataset.covered).toBe("false");
    await act(async () => {
      modal.setAttribute("data-covers-viewport", "");
    });
    expect(view.getByText("Conversation").dataset.covered).toBe("true");
    expect(view.getByText("Results").dataset.covered).toBe("true");
    expect(view.getByText("Sidebar").dataset.covered).toBe("true");
    await act(async () => {
      modal.open = false;
    });
    expect(view.getByText("Conversation").dataset.covered).toBe("false");
    expect(view.getByText("Results").dataset.covered).toBe("false");
    width = 700;
    fireEvent(window, new Event("resize"));
    expect(view.getByText("Conversation").dataset.covered).toBe("true");
    view.rerender(<ChannelsFrame {...props} />);
    expect(view.getByText("Conversation").dataset.covered).toBe("false");
    view.rerender(<ChannelsFrame {...props} compact />);
    expect(view.getByText("Sidebar").dataset.covered).toBe("true");
    view.rerender(<ChannelsFrame {...props} compact drawerOpen />);
    expect(view.getByText("Sidebar").dataset.covered).toBe("false");
  } finally {
    modal.remove();
    bounds.mockRestore();
  }
});

function CodeReaderWithPeer({
  workspace,
  peer,
}: {
  workspace: TeamWorkspace;
  peer: string;
}) {
  const reader = usePublishedReaderWindow("general", "General");
  return (
    <ProfileCardSettings value={{ workspace }}>
      <PublishedReaderWindow value={reader.value}>
        <ChannelsFrame {...frame()} compact>
          <MessageAuthorAvatar
            post={{}}
            profile={{ id: peer, lastPictureUpdate: null }}
            language="en"
            className="timeline-avatar"
          >
            P
          </MessageAuthorAvatar>
          <CodePreview
            origin={{ authorName: "Peer" }}
            source={{ language: null, text: "A code example" }}
            locale="en"
          />
        </ChannelsFrame>
        <PublishedCodeReader reader={reader} />
      </PublishedReaderWindow>
    </ProfileCardSettings>
  );
}

test("releases a peer author watch while the published code reader covers the messages", async () => {
  const mobile = vi.spyOn(platform, "isMobile", "get").mockReturnValue(true);
  const nativeDialog = HTMLDialogElement.prototype;
  nativeDialog.showModal = function () {
    this.open = true;
  };
  nativeDialog.close = function () {
    this.open = false;
  };
  onTestFinished(() => {
    mobile.mockRestore();
    Reflect.deleteProperty(nativeDialog, "showModal");
    Reflect.deleteProperty(nativeDialog, "close");
  });
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        queueMicrotask(() =>
          this.callback(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      unobserve() {}
    },
  );
  const peer = "p".repeat(26);
  const userId = "a".repeat(26);
  const presence = accountPresence(new Configuration(), userId);
  const stop = vi.fn();
  const watch = vi.spyOn(presence, "watch").mockReturnValue(stop);
  const workspace = {
    online: true,
    userId,
    connection: { presence },
    policy: { server: { value: { userStatusesEnabled: true } } },
  } as TeamWorkspace;
  const view = render(<CodeReaderWithPeer workspace={workspace} peer={peer} />);
  await waitFor(() =>
    expect(watch).toHaveBeenCalledExactlyOnceWith([peer], expect.any(Function)),
  );
  fireEvent.click(view.getByRole("button", { name: /Open code/ }));
  const reader = view.getByRole("dialog", { name: "Code" });
  expect(reader.dataset.presentation).toBe("screen");
  await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
  expect(watch).toHaveBeenCalledTimes(1);
  fireEvent.click(within(reader).getByRole("button", { name: "Back" }));
  await waitFor(() => expect(watch).toHaveBeenCalledTimes(2));
  expect(view.queryByRole("dialog", { name: "Code" })).toBeNull();
});

test("anchors reopened results within a standalone reading pane", () => {
  vi.stubGlobal("innerWidth", 1180);
  vi.stubGlobal("innerHeight", 840);
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("mentions-pane")
        ? new DOMRect(260, 46, 920, 794)
        : new DOMRect();
    });
  const base = <aside className="mentions-pane">Mentions</aside>;
  try {
    const view = render(
      <ChannelsFrame
        {...frame()}
        standalonePanel
        sidePanel={base}
        searchDrawer={{
          queryKey: "window",
          content: "Search results",
          collapse() {},
        }}
      />,
    );
    const overlay = view.getByText("Search results");
    expect(overlay.style.width).toBe("420px");
    expect(overlay.style.height).toBe("794px");
    expect(overlay.style.left).toBe("760px");
    view.rerender(
      <ChannelsFrame {...frame()} standalonePanel sidePanel={base} />,
    );
    expect(view.getByText("Mentions")).toBeTruthy();
  } finally {
    bounds.mockRestore();
  }
});

test("anchors thread results between the channel heading and the live reply editor", () => {
  vi.stubGlobal("innerWidth", 1180);
  vi.stubGlobal("innerHeight", 840);
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      if (this.matches(".channels-thread"))
        return new DOMRect(760, 46, 420, 794);
      if (this.matches(".thread-composer-frame"))
        return new DOMRect(760, 700, 420, 140);
      if (this.matches(".channels-conversation > header"))
        return new DOMRect(260, 46, 500, 78);
      return new DOMRect();
    });
  const thread = {
    id: "root",
    title: "Thread",
    close: vi.fn(),
    content: (
      <div className="thread-window">
        <button type="button">Reply item</button>
        <PresenceProbe label="Thread presence" />
        <div className="thread-composer-frame">
          <textarea aria-label="Reply draft" defaultValue="Keep this draft" />
        </div>
      </div>
    ),
  };
  const collapse = vi.fn();
  try {
    const view = render(
      <ChannelsFrame
        {...frame()}
        thread={thread}
        searchDrawer={{ queryKey: "search", content: "Results", collapse }}
      />,
    );
    const overlay = view.getByText("Results");
    expect(overlay.style.height).toBe("654px");
    expect(overlay.style.getPropertyValue("--search-heading-height")).toBe(
      "78px",
    );
    expect(view.getByText("Reply item").inert).toBe(true);
    expect(view.getByText("Thread presence").dataset.covered).toBe("true");
    const editor = view.getByRole("textbox", { name: "Reply draft" });
    fireEvent.pointerDown(editor);
    expect(collapse).toHaveBeenCalledOnce();
    view.rerender(<ChannelsFrame {...frame()} thread={thread} />);
    expect(view.getByRole("button", { name: "Reply item" }).inert).toBe(false);
    expect(view.getByText("Thread presence").dataset.covered).toBe("false");
    expect(view.getByDisplayValue("Keep this draft")).toBe(editor);
  } finally {
    bounds.mockRestore();
  }
});

test("keeps one named conversation and wires the team, account and navigation actions", () => {
  const props = frame();
  const { rerender } = render(<ChannelsFrame {...props} />);
  const mobile = ["android", "ios"].includes(
    process.env.TAURI_ENV_PLATFORM ?? "",
  );
  expect(Boolean(screen.queryByRole("img", { name: "Ummka" }))).toBe(mobile);
  expect(screen.getByRole("main", { name: "General" })).toBeTruthy();
  const account = screen.getByRole("button", { name: labels.account });
  expect(account.hasAttribute("data-tauri-drag-region")).toBe(false);
  fireEvent.click(account);
  fireEvent.click(screen.getByRole("button", { name: "Switch team, Aurora" }));
  fireEvent.click(screen.getByRole("button", { name: labels.navigation }));
  expect(props.onAccount).toHaveBeenCalledOnce();
  expect(props.onTeam).toHaveBeenCalledOnce();
  expect(props.onNavigation).toHaveBeenCalledOnce();
  rerender(<ChannelsFrame {...props} channel={null} />);
  expect(screen.getByRole("main", { name: "Choose a channel" })).toBeTruthy();
});

test("exposes the whole team name and updates the decorative initial in the same menu opener", () => {
  const props = frame();
  const { rerender } = render(<ChannelsFrame {...props} />);
  const team = screen.getByRole("button", { name: "Switch team, Aurora" });
  expect(team.dataset.tooltip).toBe("Aurora");
  expect(team.getAttribute("aria-haspopup")).toBe("dialog");
  const initial = within(team).getByText("A");
  expect(initial.getAttribute("aria-hidden")).toBe("true");

  const nextName = "Сверхдлинная рабочая команда северного направления";
  rerender(<ChannelsFrame {...props} teamName={nextName} />);
  expect(screen.getByRole("button", { name: `Switch team, ${nextName}` })).toBe(
    team,
  );
  expect(team.dataset.tooltip).toBe(nextName);
  expect(initial.textContent).toBe("С");
  fireEvent.click(team);
  expect(props.onTeam).toHaveBeenCalledExactlyOnceWith(team);
});

test.each(["e\u0301", "🇪🇪", "👩🏽‍💻"])(
  "keeps the whole first team-name grapheme %s with its original case",
  (initial) => {
    const teamName = `${initial} Studio`;
    render(<ChannelsFrame {...frame()} teamName={teamName} />);
    const button = screen.getByRole("button", {
      name: `Switch team, ${teamName}`,
    });
    expect(within(button).getByText(initial).getAttribute("aria-hidden")).toBe(
      "true",
    );
  },
);

test("loads only the visible current team image and retires older versions and accounts", async () => {
  let intersect: IntersectionObserverCallback | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe() {
        intersect = this.callback;
      }
      disconnect() {
        if (intersect === this.callback) intersect = undefined;
      }
    },
  );
  vi.stubGlobal(
    "Image",
    class {
      decode = async () => {};
    },
  );
  const address = {
    url: "ummka-image://localhost/confirmed-team",
    result: async () => null,
  };
  const lifetime = new AbortController();
  let delayed!: (value: typeof address) => void;
  const old = new Promise<typeof address>((resolve) => {
    delayed = resolve;
  });
  const read = vi
    .fn<(_source: unknown, signal: AbortSignal) => Promise<typeof address>>()
    .mockReturnValueOnce(old)
    .mockResolvedValue(address);
  const source = {
    account: {
      lifetime: lifetime.signal,
      imageSources: { peek: () => undefined, acquire: read },
    },
    id: "a".repeat(26),
    lastTeamIconUpdate: 1,
    online: true,
  };
  const props = frame();
  const { rerender } = render(<ChannelsFrame {...props} teamIcon={source} />);
  const team = screen.getByRole("button", { name: "Switch team, Aurora" });
  const icon = within(team).getByText("A", { exact: true });
  const visibility = (isIntersecting: boolean) =>
    act(async () => {
      intersect?.(
        [{ isIntersecting } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
  await visibility(false);
  expect(read).not.toHaveBeenCalled();
  await visibility(true);
  const signal = read.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);

  const version = { ...source, lastTeamIconUpdate: 2 };
  rerender(<ChannelsFrame {...props} teamIcon={version} />);
  expect(signal?.aborted).toBe(true);
  await act(async () => delayed(address));
  expect(icon.querySelector("img")).toBeNull();
  await visibility(true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(icon.querySelector("img")?.getAttribute("src")).toBe(address.url);
  expect(icon.textContent).toBe("A");
  const pending = icon.querySelector("img");
  expect(pending?.alt).toBe("");
  if (!pending) throw Error("Missing registered image");
  fireEvent.load(pending);
  expect(icon.textContent).toBe("");

  rerender(
    <ChannelsFrame
      {...props}
      channel={{ id: "second", title: "Second" }}
      teamIcon={{ ...version }}
    />,
  );
  await visibility(true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1][1].aborted).toBe(false);

  rerender(
    <ChannelsFrame
      {...props}
      teamName="Arctic"
      teamIcon={{ ...version, id: "b".repeat(26) }}
    />,
  );
  expect(icon.querySelector("img")).toBeNull();
  expect(icon.textContent).toBe("A");
  expect(read.mock.calls[1][1].aborted).toBe(true);
  await visibility(true);
  expect(icon.querySelector("img")).toBeTruthy();
  await act(async () => lifetime.abort());
  expect(icon.querySelector("img")).toBeNull();
  expect(read.mock.calls[2][1].aborted).toBe(true);
});

test("acquires the verified image after the original request failed to return an address", async () => {
  let intersect: IntersectionObserverCallback | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe() {
        intersect = this.callback;
      }
      disconnect() {}
    },
  );
  const address = { url: "blob:team-icon", result: async () => null };
  const peek = vi.fn<() => typeof address | undefined>();
  const acquire = vi
    .fn<() => Promise<typeof address>>()
    .mockRejectedValueOnce(new Error("Image grant failed"))
    .mockResolvedValue(address);
  const source = {
    account: {
      lifetime: new AbortController().signal,
      imageSources: { peek, acquire },
    },
    id: "a".repeat(26),
    lastTeamIconUpdate: 1,
    online: true,
  };
  const props = frame();
  const { rerender } = render(<ChannelsFrame {...props} teamIcon={source} />);
  await act(async () => {
    intersect?.(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  });
  const team = screen.getByRole("button", { name: "Switch team, Aurora" });
  expect(acquire).toHaveBeenCalledOnce();
  expect(team.querySelector("img")).toBeNull();
  peek.mockReturnValue(address);
  rerender(<ChannelsFrame {...props} teamIcon={{ ...source, revision: 1 }} />);
  expect(acquire).toHaveBeenCalledTimes(2);
  expect(team.querySelector("img")?.src).toBe(address.url);
});

test("restores the same team icon URL after its image is verified", async () => {
  const address = { url: "blob:team-icon", result: async () => null };
  const source = {
    account: {
      lifetime: new AbortController().signal,
      imageSources: { peek: () => address, acquire: async () => address },
    },
    id: "a".repeat(26),
    lastTeamIconUpdate: 1,
    online: true,
  };
  const props = frame();
  const { rerender } = render(<ChannelsFrame {...props} teamIcon={source} />);
  const team = screen.getByRole("button", { name: "Switch team, Aurora" });
  const image = team.querySelector("img");
  if (!image) throw Error("Missing initial team icon request");
  fireEvent.error(image);
  expect(team.querySelector("img")).toBeNull();
  rerender(<ChannelsFrame {...props} teamIcon={{ ...source, revision: 1 }} />);
  const restored = team.querySelector("img");
  expect(restored?.src).toBe(address.url);
  if (!restored) throw Error("Missing retried team icon request");
  expect(getComputedStyle(restored).visibility).toBe("hidden");
  fireEvent.load(restored);
  expect(getComputedStyle(restored).visibility).toBe("visible");
  rerender(<ChannelsFrame {...props} teamIcon={{ ...source, revision: 2 }} />);
  expect(team.querySelector("img")).toBe(restored);
});

test("restores the thread opener, or the heading after removal, and keeps the conversation mounted", () => {
  const props = frame();
  const { rerender } = render(<ChannelsFrame {...props} />);
  const draft = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.change(draft, { target: { value: "Local draft" } });
  const open = screen.getByRole("button", { name: "Open replies" });
  const thread = {
    id: "post",
    title: "Replies",
    subtitle: "# General",
    content: <p>Reply content</p>,
    close: vi.fn(),
  };
  // A pointer click in WebKit can open a thread without focusing the button.
  fireEvent.click(open);
  rerender(<ChannelsFrame {...props} thread={thread} />);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Replies", description: "# General" }),
  );
  // A desktop reader can return to the draft while the thread stays visible.
  draft.focus();
  fireEvent.click(screen.getByRole("button", { name: labels.closeThread }));
  expect(thread.close).toHaveBeenCalledOnce();
  rerender(<ChannelsFrame {...props} />);
  expect(document.activeElement).toBe(open);
  expect(screen.getByRole("textbox")).toBe(draft);
  expect(draft.value).toBe("Local draft");
  rerender(<ChannelsFrame {...props} thread={thread} />);
  rerender(
    <ChannelsFrame {...props} thread={thread}>
      <p>Post was removed</p>
    </ChannelsFrame>,
  );
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Replies" }),
  );
  rerender(
    <ChannelsFrame {...props}>
      <p>Post was removed</p>
    </ChannelsFrame>,
  );
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "General" }),
  );
});

test("restores the second opener after switching threads and clicking back into the conversation", () => {
  const props = frame();
  const { rerender } = render(<ChannelsFrame {...props} />);
  const first = screen.getByRole("button", { name: "Open replies" });
  const second = screen.getByRole("button", { name: "Open another thread" });
  const thread = {
    id: "first",
    title: "First thread",
    subtitle: "# General",
    content: <p>First reply</p>,
    close: vi.fn(),
  };
  const otherContext =
    "Darya Morozova, Egor Zimin, Alexandra Severova, Gleb Torosov";
  fireEvent.click(first);
  rerender(<ChannelsFrame {...props} thread={thread} />);
  fireEvent.click(second);
  rerender(
    <ChannelsFrame
      {...props}
      thread={{
        ...thread,
        id: "second",
        title: "Second thread",
        subtitle: otherContext,
      }}
    />,
  );
  expect(document.activeElement).toBe(
    screen.getByRole("heading", {
      name: "Second thread",
      description: otherContext,
    }),
  );
  fireEvent.click(screen.getByRole("textbox"));
  rerender(<ChannelsFrame {...props} />);
  expect(document.activeElement).toBe(second);
});

test("returns to the selected sidebar row or the team control when the row disappears", () => {
  const props = frame();
  const { rerender } = render(<ChannelsFrame {...props} />);
  rerender(<ChannelsFrame {...props} page="navigation" />);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "General row" }),
  );
  rerender(<ChannelsFrame {...props} />);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "General" }),
  );
  rerender(<ChannelsFrame {...props} navigation={null} page="navigation" />);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Switch team, Aurora" }),
  );
});

test("reserves the inbox size button for a selected discussion", () => {
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
  width.mockReturnValue(1440);
  try {
    const props = {
      ...frame(),
      inboxPlaceholder: {
        title: "Discussion",
        message: "Choose a discussion",
      },
    };
    const thread = {
      id: "selected",
      title: "Replies",
      content: <p>Reply content</p>,
      close: vi.fn(),
    };
    const { rerender } = render(<ChannelsFrame {...props} />);
    const placeholder = () =>
      within(screen.getByRole("complementary", { name: "Discussion" }));
    const selected = () =>
      within(screen.getByRole("complementary", { name: "Replies" }));
    const separator = () =>
      screen.queryByRole("separator", { name: "Side pane width" });

    expect(placeholder().getByText("Choose a discussion").tagName).toBe("P");
    expect(placeholder().queryAllByRole("button")).toHaveLength(0);
    expect(separator()).toBeNull();

    rerender(<ChannelsFrame {...props} thread={thread} />);
    fireEvent.click(
      selected().getByRole("button", { name: "Restore narrow panel" }),
    );
    expect(separator()?.getAttribute("aria-valuenow")).toBe("756");

    rerender(<ChannelsFrame {...props} />);
    expect(placeholder().getByText("Choose a discussion").tagName).toBe("P");
    expect(placeholder().queryAllByRole("button")).toHaveLength(0);
    expect(separator()?.getAttribute("aria-valuenow")).toBe("756");

    rerender(<ChannelsFrame {...props} thread={thread} />);
    fireEvent.click(selected().getByRole("button", { name: "Expand panel" }));
    expect(separator()).toBeNull();
    expect(
      selected().getByRole("button", { name: "Restore narrow panel" }),
    ).toBe(document.activeElement);
  } finally {
    width.mockRestore();
  }
});

test("another failed resize publishes the storage warning again", () => {
  const width = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockReturnValue(1440);
  const save = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Pane width storage is unavailable");
  });
  try {
    const layout = (copied: boolean) => (
      <>
        <ChannelsFrame {...frame()} />
        {copied && <FeedbackNotice>Message link copied.</FeedbackNotice>}
      </>
    );
    const { rerender } = render(layout(false));
    const resize = () =>
      fireEvent.keyDown(
        screen.getByRole("separator", { name: "Navigation pane width" }),
        { key: "ArrowRight" },
      );
    const warning = () =>
      screen.getByText("Couldn’t save or load pane widths on this device.");
    resize();
    const first = warning();
    expect(first.hasAttribute("data-feedback-covered")).toBe(false);
    rerender(layout(true));
    expect(first.hasAttribute("data-feedback-covered")).toBe(true);
    rerender(layout(false));
    expect(first.hasAttribute("data-feedback-covered")).toBe(true);

    resize();
    expect(save).toHaveBeenCalledTimes(2);
    expect(warning()).not.toBe(first);
    expect(warning().hasAttribute("data-feedback-covered")).toBe(false);
  } finally {
    save.mockRestore();
    width.mockRestore();
  }
});

test("restores focus to a thread when the retained Files pane is hidden", () => {
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
  const observers = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe() {
        observers.add(this.callback);
      }
      disconnect() {
        observers.delete(this.callback);
      }
    },
  );
  try {
    width.mockReturnValue(1440);
    render(
      <ChannelsFrame
        {...frame()}
        sidePanel={
          <aside hidden>
            <header className="context-panel-header">
              <h2 tabIndex={-1}>Channel files</h2>
            </header>
          </aside>
        }
        sidePanelHidden
        thread={{
          id: "file-reply",
          title: "Replies",
          content: <p>Reply with an attachment</p>,
          close: vi.fn(),
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Expand panel" }));
    const restore = screen.getByRole("button", {
      name: "Restore narrow panel",
    });
    vi.spyOn(restore, "getClientRects").mockReturnValue({
      length: 1,
    } as DOMRectList);
    width.mockReturnValue(820);
    act(() => {
      for (const observe of observers) observe();
    });
    expect(restore.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Replies" }),
    );
    expect(
      screen.getByRole("button", { name: "Back to channel" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("separator", { name: "Side pane width" }),
    ).toBeNull();
    width.mockReturnValue(1440);
    act(() => {
      for (const observe of observers) observe();
    });
    expect(
      screen.getByRole("button", { name: "Restore narrow panel" }),
    ).toBeTruthy();
  } finally {
    width.mockRestore();
  }
});

test("moves focus into the single inbox thread and keeps the navigation resizer", async () => {
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
  width.mockReturnValue(820);
  try {
    const props = {
      ...frame(),
      children: (
        <ConversationPaneVisible.Consumer>
          {(visible) => (
            <button type="button" data-visible={visible}>
              Open replies
            </button>
          )}
        </ConversationPaneVisible.Consumer>
      ),
      inboxPlaceholder: {
        title: "Discussion",
        message: "Choose a discussion",
      },
    };
    const { rerender } = render(<ChannelsFrame {...props} />);
    const row = screen.getByRole("button", { name: "Open replies" });
    expect(row.dataset.visible).toBe("true");
    row.focus();
    rerender(
      <ChannelsFrame
        {...props}
        thread={{
          id: "selected",
          title: "Replies",
          subtitle: "# General",
          openChannel: vi.fn(),
          content: <p>Reply content</p>,
          retainOpener: true,
          close: vi.fn(),
        }}
      />,
    );
    expect(row.dataset.visible).toBe("false");
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Replies" }),
    );
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Back to threads" }),
    );
    await userEvent.tab();
    const channel = screen.getByRole("button", { name: "# General" });
    expect(document.activeElement).toBe(channel);
    expect(channel.dataset.tooltip).toBe("# General");
    expect(channel.dataset.tooltipOverflow).toBe("");
    expect(
      screen.queryByRole("button", { name: "Restore narrow panel" }),
    ).toBeNull();
    expect(
      screen.getByRole("separator", { name: "Navigation pane width" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("separator", { name: "Side pane width" }),
    ).toBeNull();
  } finally {
    width.mockRestore();
  }
});

function observerFixture(userId: string) {
  const visits: {
    ids: string[];
    reply(rows: unknown[], status?: number): void;
    signal: AbortSignal;
  }[] = [];
  const observer = accountPresence(
    new Configuration({
      basePath: "https://chat.example.test",
      fetchApi: (_url, init) =>
        new Promise((resolve) =>
          visits.push({
            ids: JSON.parse(String(init?.body)),
            signal: init?.signal as AbortSignal,
            reply: (rows, status) => resolve(Response.json(rows, { status })),
          }),
        ),
    }),
    userId,
  );
  return {
    visits,
    source: {
      userId,
      observer,
      enabled: true,
      sessionIssue: vi.fn(),
    },
  };
}

function statusRow(userId: string, status: string, manual = false) {
  return {
    user_id: userId,
    status,
    manual,
    last_activity_at: 0,
    dnd_end_time: 0,
  };
}

test("the account button announces the owner's confirmed status and keeps keyboard focus through updates", async () => {
  vi.useFakeTimers();
  try {
    const props = frame();
    const { source, visits } = observerFixture("a".repeat(26));
    const { rerender } = render(
      <ChannelsFrame
        {...props}
        accountPresence={source}
        accountDescription="Description retained"
        language="ru"
      />,
    );
    const account = screen.getByRole("button", { name: labels.account });
    account.focus();
    expect(account.getAttribute("aria-description")).toBe(
      "Description retained",
    );
    const statuses = [
      ["online", false, "online", "В сети"],
      ["away", false, "away", "Отошёл"],
      ["dnd", true, "dnd", "Не беспокоить"],
      ["offline", true, "invisible", "Невидимый"],
      ["offline", false, "offline", "Не в сети"],
      ["ooo", false, "ooo", "Вне офиса"],
    ] as const;
    for (const [i, [status, manual, badge, label]] of statuses.entries()) {
      await act(() => vi.advanceTimersByTimeAsync(i === 0 ? 0 : 60_000));
      expect(visits.map((v) => v.ids)).toEqual(
        Array(i + 1).fill([source.userId]),
      );
      await act(async () =>
        visits[i].reply([statusRow(source.userId, status, manual)]),
      );
      const described = screen.getByRole("button", {
        name: labels.account,
        description: `Description retained. ${label}`,
      });
      expect(described).toBe(account);
      expect(
        described
          .querySelector("[data-presence]")
          ?.getAttribute("data-presence"),
      ).toBe(badge);
      expect(described.dataset.tooltip).toBe(`Description retained · ${label}`);
      expect(document.activeElement).toBe(account);
    }
    rerender(
      <ChannelsFrame
        {...props}
        accountPresence={source}
        language="ru"
        focusChannelChange={false}
        channel={{ id: "next", title: "Next" }}
      />,
    );
    expect(
      screen.getByRole("button", {
        name: labels.account,
        description: "Вне офиса",
      }),
    ).toBe(account);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(visits).toHaveLength(7);
    await act(async () => visits[6].reply([]));
    expect(account.hasAttribute("aria-description")).toBe(false);
    expect(account.hasAttribute("aria-describedby")).toBe(false);
    expect(account.querySelector("[data-presence]")).toBeNull();
    expect(document.activeElement).toBe(account);
  } finally {
    vi.useRealTimers();
  }
});

test("the visible connected owner is rechecked on resume and late results from the previous account stay out", async () => {
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("visible");
  try {
    const props = frame();
    const first = observerFixture("a".repeat(26)),
      next = observerFixture("b".repeat(26));
    const { rerender } = render(
      <ChannelsFrame
        {...props}
        accountPresence={{ ...first.source, enabled: false }}
      />,
    );
    const account = screen.getByRole("button", { name: labels.account });
    await act(async () => {});
    expect(first.visits).toHaveLength(0);
    rerender(<ChannelsFrame {...props} accountPresence={first.source} />);
    await act(async () => {});
    expect(first.visits.map((v) => v.ids)).toEqual([[first.source.userId]]);
    await act(async () =>
      first.visits[0].reply([statusRow(first.source.userId, "dnd")]),
    );
    expect(account.querySelector('[data-presence="dnd"]')).toBeTruthy();
    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    expect(account.querySelector("[data-presence]")).toBeNull();
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => {});
    expect(first.visits).toHaveLength(2);
    expect(account.querySelector("[data-presence]")).toBeNull();
    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    expect(first.visits[1].signal.aborted).toBe(true);
    await act(async () =>
      first.visits[1].reply([statusRow(first.source.userId, "online")]),
    );
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => {});
    expect(first.visits).toHaveLength(3);
    rerender(<ChannelsFrame {...props} accountPresence={next.source} />);
    await act(async () => {});
    expect(first.visits[2].signal.aborted).toBe(true);
    await act(async () =>
      first.visits[2].reply([statusRow(first.source.userId, "online")]),
    );
    expect(account.querySelector("[data-presence]")).toBeNull();
    expect(next.visits.map((v) => v.ids)).toEqual([[next.source.userId]]);
    await act(async () =>
      next.visits[0].reply([statusRow(next.source.userId, "away")]),
    );
    expect(account.querySelector('[data-presence="away"]')).toBeTruthy();
    account.focus();
    await userEvent.setup().keyboard("{Enter}");
    expect(props.onAccount).toHaveBeenCalledOnce();
    rerender(
      <ChannelsFrame
        {...props}
        accountPresence={{ ...next.source, enabled: false }}
      />,
    );
    expect(account.querySelector("[data-presence]")).toBeNull();
    expect(account.hasAttribute("aria-description")).toBe(false);
    expect(account.hasAttribute("aria-describedby")).toBe(false);
    rerender(<ChannelsFrame {...props} accountPresence={next.source} />);
    await act(async () => {});
    expect(next.visits).toHaveLength(2);
    await act(async () =>
      next.visits[1].reply([statusRow(next.source.userId, "ooo")]),
    );
    expect(account.querySelector('[data-presence="ooo"]')).toBeTruthy();
    rerender(
      <ChannelsFrame
        {...props}
        accountName=""
        accountDescription="Profile loading"
        accountPresence={next.source}
      />,
    );
    expect(account.getAttribute("aria-description")).toBe("Profile loading");
    expect(account.querySelector("[data-presence]")).toBeNull();
  } finally {
    visibility.mockRestore();
  }
});

test.each(["confirmed logout cleanup", "401 while logout is pending"] as const)(
  "a retained account window does not resubscribe after %s",
  async (reason) => {
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("visible");
    try {
      const { source, visits } = observerFixture("a".repeat(26));
      render(<ChannelsFrame {...frame()} accountPresence={source} />);
      await act(async () => {});
      expect(visits.map((visit) => visit.ids)).toEqual([[source.userId]]);
      if (reason === "confirmed logout cleanup") {
        await act(async () =>
          visits[0].reply([statusRow(source.userId, "online")]),
        );
        screen.getByRole("button", {
          name: labels.account,
          description: "Online",
        });
        act(() => source.observer.close());
      } else {
        // AccountTeamWindow retains the connection while a logout result is pending.
        await act(async () => visits[0].reply([], 401));
        expect(source.sessionIssue).toHaveBeenCalledWith("unauthorized");
      }

      for (const state of ["hidden", "visible"] as const) {
        visibility.mockReturnValue(state);
        fireEvent(document, new Event("visibilitychange"));
      }
      await act(async () => {});
      expect(visits).toHaveLength(1);
      const button = screen.getByRole("button", { name: labels.account });
      expect(button.hasAttribute("aria-describedby")).toBe(false);
      expect(button.querySelector("[data-presence]")).toBeNull();
    } finally {
      visibility.mockRestore();
    }
  },
);

test.each(["thread", "panel"])(
  "the compact drawer releases and restores %s mention registrations",
  (pane) => {
    const release = vi.fn();
    const register = vi.fn(() => release);
    const scope: MentionProfiles = {
      account: {
        lifetime: new AbortController().signal,
      } as MentionProfiles["account"],
      route: "directory",
      userId: "viewer",
      online: true,
      groupChannel: undefined,
      dialog: vi.fn(),
      destination: {
        format: "username",
        directory: { value: null, status: "loading" },
        refresh: vi.fn(),
        choose: vi.fn(),
        sessionIssue: vi.fn(),
      },
      register,
      person: () => undefined,
      group: () => undefined,
      unmatched: () => false,
    };
    const token = (
      <PublishedMentionText
        node={{ kind: "mention", handle: "only_here", text: "@only_here" }}
      />
    );
    const location =
      pane === "panel"
        ? { sidePanel: token }
        : {
            thread: {
              id: "post",
              title: "Replies",
              subtitle: "# General",
              content: token,
              close: vi.fn(),
            },
          };
    const display = (drawerOpen: boolean) => (
      <PublishedMentionProfiles value={scope}>
        <ChannelsFrame
          {...frame()}
          compact
          drawerOpen={drawerOpen}
          {...location}
        />
      </PublishedMentionProfiles>
    );
    const { rerender } = render(display(false));
    expect(register).toHaveBeenCalledExactlyOnceWith("only_here", undefined);
    rerender(display(true));
    expect(release).toHaveBeenCalledOnce();
    expect(screen.getByText("@only_here")).toBeTruthy();
    rerender(display(false));
    expect(register).toHaveBeenCalledTimes(2);
  },
);

test("the account keeps one tooltip and opens from the emoji before the avatar", () => {
  const props = frame();
  const id = "a".repeat(26);
  const profiles = createWarmAuthorProfiles();
  const { getByRole } = render(
    <ProfileCardSettings value={{ statusProfiles: profiles }}>
      <ChannelsFrame
        {...props}
        accountDescription="Alex"
        accountProfile={{ id, lastPictureUpdate: null }}
      />
    </ProfileCardSettings>,
  );
  const account = getByRole("button", { name: labels.account });
  const status = { emoji: "mattermost", text: "", expiresAt: null };
  act(() => profiles.observeStatus(id, 6, status));
  const mark = account.querySelector(".custom-user-status-mark");
  expect(
    mark?.nextElementSibling?.classList.contains("channels-account-glyph"),
  ).toBe(true);
  expect(account.dataset.tooltip).toBe("Alex");
  expect(account.querySelector("[data-tooltip]")).toBeNull();
  expect(
    getByRole("button", {
      name: labels.account,
      description: "Alex. mattermost",
    }),
  ).toBe(account);
  if (!mark) throw Error("Status emoji missing");
  fireEvent.click(mark);
  expect(props.onAccount).toHaveBeenCalledOnce();
  act(() => profiles.observeStatus(id, 7, { ...status, text: "On call" }));
  expect(account.dataset.tooltip).toBe("Alex · On call");
  act(() => profiles.observeStatus(id, 8, null));
  expect(account.hasAttribute("data-custom-status")).toBe(false);
  expect(account.dataset.tooltip).toBe("Alex");
});
