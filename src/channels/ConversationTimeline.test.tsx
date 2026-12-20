import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { type PropsWithChildren, useLayoutEffect } from "react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { isAndroid, isMobile } from "../build-platform.ts";
import {
  accountDelivery,
  type PendingPost,
} from "../mattermost/account-delivery.ts";
import type { LocalChannelWindow } from "../mattermost/local-history.ts";
import { outgoingRowState } from "../mattermost/outgoing-row-state.ts";
import { createPostActivity } from "../mattermost/post-activity.ts";
import {
  ConversationTimeline,
  useChannelSwitchFade,
} from "./ConversationTimeline.tsx";
import {
  articleKey,
  conversationRows,
  type OutgoingPlacement,
  outgoingMessage,
} from "./conversation-rows.ts";
import { outgoingDescription } from "./outgoing-copy.ts";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { PostActionScope, usePostActionScope } from "./post-action-scope.ts";
import { TimelineDays } from "./TimelineDays.tsx";
import type { TimelineViewport } from "./timeline-viewport.ts";
import { useConversationOutgoing } from "./use-conversation-outgoing.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import {
  useWorkspaceFeedback,
  WorkspaceFeedback,
} from "./WorkspaceFeedback.tsx";
import { channelPageSize } from "./workspace-data.ts";

import "./workspace-dom.test-utils.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function ReadingWorkspace({
  denied,
  ...props
}: ComponentProps<typeof ConversationTimeline> & {
  viewport: TimelineViewport;
  denied?: boolean;
}) {
  useChannelSwitchFade(
    props.channelId,
    !denied && props.page !== null,
    props.viewport,
  );
  return denied ? null : <ConversationTimeline {...props} />;
}

test.skipIf(isMobile)(
  "a cold channel at a narrow desktop width fades once after its page arrives",
  () => {
    vi.stubGlobal("innerWidth", 650);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-reduced-motion: no-preference)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const original = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "animate",
    );
    const animate = vi.fn(() => ({ cancel: vi.fn() }));
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value: animate,
    });
    try {
      const props = {
        ...view,
        connection: account([]).connection,
        viewport: { current: null },
      };
      const screen = render(<ReadingWorkspace {...props} />);
      screen.rerender(<ReadingWorkspace {...props} denied />);
      expect(props.viewport.current).toBeNull();
      screen.rerender(
        <ReadingWorkspace {...props} channelId="incoming" page={null} />,
      );
      expect(animate).not.toHaveBeenCalled();
      screen.rerender(
        <ReadingWorkspace {...props} channelId="incoming" page={page()} />,
      );
      expect(animate).toHaveBeenCalledExactlyOnceWith(
        [{ opacity: 0.55 }, { opacity: 1 }],
        { duration: 150, easing: "ease-out" },
      );
      screen.rerender(
        <ReadingWorkspace {...props} channelId="incoming" page={page()} />,
      );
      expect(animate).toHaveBeenCalledOnce();
    } finally {
      if (original)
        Object.defineProperty(HTMLElement.prototype, "animate", original);
      else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  },
);

function pending(n: number, extra: Partial<PendingPost> = {}): PendingPost {
  return {
    sequence: n,
    pendingId: "pending-" + n,
    channelId: "general",
    rootId: null,
    message: "same",
    createdAt: n,
    previousLogin: false,
    confirmedPostId: null,
    files: [],
    attempt: 1,
    refusal: null,
    ...extra,
  };
}
function server(
  id: string,
  time: number,
  extra: Partial<LocalChannelWindow["posts"][number]> = {},
): LocalChannelWindow["posts"][number] {
  return {
    id,
    channelId: "general",
    rootId: null,
    userId: "me",
    type: "",
    message: "same",
    messageSource: null,
    hashtags: "",
    isPinned: false,
    createAt: time,
    updateAt: time,
    editAt: 0,
    ...extra,
  };
}
const end = { kind: "end" } as const;
function page(...posts: LocalChannelWindow["posts"]): LocalChannelWindow {
  return { posts, older: end, newer: end, firstInaccessiblePostTime: 0 };
}
function account(rows: PendingPost[], online = false) {
  let listener = () => {};
  const saved = [...rows];
  const connection = {
    rid: 1,
    lifetime: new AbortController().signal,
    readPendingPosts: vi.fn(
      async ({
        channelId,
        rootId,
        before,
        limit,
      }: {
        channelId: string;
        rootId?: string;
        before?: number | string;
        limit: number;
      }) =>
        saved
          .filter(
            (p) =>
              p.channelId === channelId &&
              p.rootId === (rootId ?? null) &&
              (before === undefined || BigInt(p.sequence) < BigInt(before)),
          )
          .slice(0, limit),
    ),
    resendPost: vi
      .fn<WorkspaceConnection["resendPost"]>()
      .mockResolvedValue({ kind: "unavailable" }),
    dismissPendingPost: vi.fn(
      async (key: { pendingId: string; attempt: number }) => {
        const index = saved.findIndex(
          (p) =>
            p.pendingId === key.pendingId &&
            p.attempt === key.attempt &&
            p.confirmedPostId === null,
        );
        if (index < 0) return false;
        saved.splice(index, 1);
        return true;
      },
    ),
    retireDeliveredPosts: vi.fn(async (ids: string[]) => {
      const removed = saved.filter(
        (p) => p.confirmedPostId && ids.includes(p.confirmedPostId),
      );
      for (const row of removed) saved.splice(saved.indexOf(row), 1);
      return removed.length;
    }),
    subscribeToPostActivity: vi.fn(
      (
        _where: { channelId: string; rootId?: string | null },
        callback: () => void,
      ) => {
        listener = callback;
        return () => {
          listener = () => {};
        };
      },
    ),
    getOutgoingPostState: (post: PendingPost) =>
      outgoingRowState(post, undefined, online),
  };
  return { connection, changed: () => listener(), saved };
}
const view = {
  channelId: "general",
  userId: "me",
  locale: "en" as const,
  offline: true,
  latest: true,
  page: null as LocalChannelWindow | null,
  author: () => undefined,
  sessionIssue: vi.fn(),
};

test("shows one panel loading status until the first page arrives", async () => {
  const { connection } = account([]);
  const props = { ...view, connection, offline: false };
  const { rerender } = render(
    <ConversationTimeline {...props} waitingMessage="Loading messages…" />,
  );
  const status = screen.getByText("Loading messages…");
  expect(status.getAttribute("role")).toBe("status");
  expect(status.closest(".panel-state--pending")).toBeTruthy();
  rerender(
    <ConversationTimeline
      {...props}
      inaccessibleBefore={123}
      waitingMessage="Loading messages…"
    />,
  );
  expect(screen.getByText("Loading messages…")).toBe(status);
  expect(
    screen.getByText("Earlier messages are unavailable on this server."),
  ).toBeTruthy();
  rerender(<ConversationTimeline {...props} page={page()} />);
  expect(status.isConnected).toBe(false);
  expect(
    screen.getByText("There are no messages in this channel yet."),
  ).toBeTruthy();
  await act(async () => {});
});

test("removing another attempt preserves a refused row until its available actions change", async () => {
  const refusal = { status: 403, code: "denied", message: "Read only" };
  const local = pending(1, { refusal });
  const store = account([pending(2), local]);
  const props = {
    ...view,
    connection: store.connection,
    history: [],
    placement: "timeline" as const,
  };
  const hook = renderHook(useConversationOutgoing, { initialProps: props });
  await waitFor(() => expect(hook.result.current.messages).toHaveLength(2));
  const attempt = hook.result.current.messages[0];
  expect(attempt.outgoing?.state.actions.sendEdited).toBe(false);
  store.saved.splice(0, 2, { ...local, files: [], refusal: { ...refusal } });
  act(() => store.changed());
  await waitFor(() => expect(hook.result.current.messages).toHaveLength(1));
  expect(hook.result.current.messages[0]).toBe(attempt);
  store.connection.getOutgoingPostState = (post) =>
    outgoingRowState(post, undefined, true);
  act(() => store.changed());
  await waitFor(() =>
    expect(
      hook.result.current.messages[0].outgoing?.state.actions.sendEdited,
    ).toBe(true),
  );
  expect(hook.result.current.messages[0]).not.toBe(attempt);
});

test("history changes reuse the outgoing row until the delivery attempt changes", async () => {
  const local = pending(1);
  const store = account([local]);
  const props = {
    ...view,
    connection: store.connection,
    history: [server("prior", 0)],
    placement: "timeline" as const,
  };
  const hook = renderHook(useConversationOutgoing, { initialProps: props });
  await waitFor(() => expect(hook.result.current.messages).toHaveLength(2));
  const attempt = hook.result.current.messages[1];
  expect(attempt.outgoing?.pendingId).toBe(local.pendingId);
  hook.rerender({
    ...props,
    history: [server("later", 3), server("prior", 2)],
  });
  expect(hook.result.current.messages[0]).toBe(attempt);
  store.saved[0] = { ...local, attempt: 2 };
  act(() => store.changed());
  await waitFor(() =>
    expect(hook.result.current.messages[0].outgoing?.attempt).toBe(2),
  );
  expect(hook.result.current.messages[0]).not.toBe(attempt);
});

test("preserves both tie orders and matches only a confirmed post of the same author, room and root", () => {
  const records = [
    pending(5, { confirmedPostId: "reply" }),
    pending(4, { confirmedPostId: "peer" }),
    pending(3, { confirmedPostId: "confirmed" }),
    pending(2, { createdAt: 1 }),
    pending(1),
    pending(0, { channelId: "wrong" }),
  ];
  const history = [
    server("reply", 8, { rootId: "root" }),
    server("peer", 8, { userId: "someone" }),
    server("confirmed", 7),
    server("tie-first", 1),
    server("tie-second", 1),
  ];
  const localRow = (post: PendingPost) =>
    outgoingMessage(
      {
        ...post,
        state: outgoingRowState(post, undefined, true),
      },
      "me",
    );
  const localRows = records.map(localRow);
  const shown = conversationRows(
    history,
    localRows,
    "general",
    null,
    "me",
    "timeline",
  );
  expect(shown.messages.map((p) => p.id)).toEqual([
    "tie-second",
    "tie-first",
    "pending-1",
    "pending-2",
    "pending-4",
    "pending-5",
    "confirmed",
    "peer",
    "reply",
  ]);
  expect(shown.matched).toEqual(["confirmed"]);
  expect(shown.messages.find((p) => p.id === "confirmed")?.localId).toBe(
    "pending-3",
  );
  expect(
    conversationRows(
      history,
      localRows,
      "general",
      null,
      "me",
      "hidden",
    ).messages.map((p) => p.id),
  ).toEqual(history.map((p) => p.id).reverse());
  const sameText = conversationRows(
    [server("different", 1)],
    [localRow(pending(1))],
    "general",
    null,
    "me",
    "timeline",
  );
  expect(sameText.messages.map((p) => p.id)).toEqual([
    "different",
    "pending-1",
  ]);
});

test("opens the bounded tail and reads an earlier page only on request", async () => {
  const { connection } = account(
    Array.from({ length: channelPageSize + 1 }, (_, i) =>
      pending(channelPageSize + 1 - i, {
        message: "attempt " + (channelPageSize + 1 - i),
      }),
    ),
  );
  render(<ConversationTimeline {...view} connection={connection} />);
  await screen.findByText("attempt " + (channelPageSize + 1));
  expect(screen.queryByText("attempt 1")).toBeNull();
  expect(connection.readPendingPosts).toHaveBeenCalledTimes(1);
  fireEvent.click(
    screen.getByRole("button", { name: "Show earlier outgoing messages" }),
  );
  await screen.findByText("attempt 1");
  expect(connection.readPendingPosts).toHaveBeenLastCalledWith({
    channelId: "general",
    rootId: undefined,
    before: 2,
    limit: channelPageSize + 1,
  });
  expect(
    screen.queryByRole("button", { name: "Show earlier outgoing messages" }),
  ).toBeNull();
  expect(screen.queryByText("No history saved on this device yet.")).toBeNull();
});

async function holdDelivery(
  rootId: string | null,
  message = "Accepted by server",
) {
  const confirmed = {
    id: "p".repeat(26),
    userId: "me",
    channelId: "general",
    rootId: rootId ?? "",
    deleteAt: 0,
  };
  let respond!: (post: typeof confirmed) => void;
  const response = new Promise<typeof confirmed>((resolve) => {
    respond = resolve;
  });
  let commit!: (matched: boolean) => void;
  const write = vi.fn().mockReturnValue(
    new Promise<boolean>((resolve) => {
      commit = resolve;
    }),
  );
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: write });
  const local = pending(1, { rootId, message });
  const store = account([local], true);
  const delivery = accountDelivery(
    1,
    (fn) => fn(),
    { createPost: () => response },
    "me",
    createPostActivity(),
    vi.fn(),
    vi.fn(),
  );
  store.connection.getOutgoingPostState = delivery.getOutgoingPostState;
  store.connection.subscribeToPostActivity.mockImplementation(
    delivery.subscribeToPostActivity,
  );
  const send = await delivery.submitStagedDraft(async () => ({
    kind: "created",
    post: local,
    draft: { message: "", revision: "sent" },
  }));
  if (send.kind !== "sending") throw Error("Expected an active request");
  return { local, store, delivery, send, write, respond, confirmed, commit };
}

test("a server response before the clock deadline stays quiet during receipt persistence", async () => {
  vi.useFakeTimers();
  try {
    const { local, store, delivery, send, write, respond, confirmed, commit } =
      await holdDelivery(null);
    const updates = vi.fn(() => delivery.isPostSending(local));
    const stop = delivery.subscribeToPostActivity(local, updates);
    await act(async () => {
      render(
        <ConversationTimeline
          {...view}
          page={page()}
          connection={store.connection}
        />,
      );
    });
    expect(screen.getByText(local.message)).toBeTruthy();
    act(() => vi.advanceTimersByTime(2999));
    await act(async () => respond(confirmed));
    expect(write.mock.calls[0]?.[0]).toBe("confirm_post_delivery");
    expect(delivery.isPostSending(local)).toBe(true);
    expect(updates).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        pendingId: local.pendingId,
        attempt: local.attempt,
        active: expect.objectContaining({ postId: confirmed.id }),
      }),
    );
    expect(updates).toHaveLastReturnedWith(true);
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.queryByRole("img", { name: "Sending…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    store.saved[0] = { ...local, confirmedPostId: confirmed.id };
    await act(async () => {
      commit(true);
      await send.completion;
    });
    stop();
    expect(updates).toHaveBeenCalledTimes(2);
    expect(updates).toHaveBeenLastCalledWith(undefined);
    expect(updates).toHaveLastReturnedWith(false);
    expect(delivery.isPostSending(local)).toBe(false);
    expect(screen.queryByRole("img", { name: "Sending…" })).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test.each([null, "r".repeat(26)])(
  "a server response joins history during receipt persistence (root %s)",
  async (rootId) => {
    const { local, store, delivery, send, respond, confirmed, commit } =
      await holdDelivery(rootId);
    const props = {
      channelId: local.channelId,
      rootId: rootId ?? undefined,
      connection: store.connection,
      userId: "me",
      history: [server("prior", 0, { rootId })],
      placement: "timeline" as const,
      locale: "en" as const,
      sessionIssue: vi.fn(),
    };
    const hook = renderHook(useConversationOutgoing, { initialProps: props });
    await act(async () => {});
    expect(hook.result.current.messages.at(-1)?.id).toBe(local.pendingId);
    await act(async () => respond(confirmed));
    const published = server(confirmed.id, 2, {
      rootId,
      message: local.message,
    });
    const independent = server("another", 2, {
      rootId,
      message: local.message,
    });
    hook.rerender({ ...props, history: [independent, published] });
    const shown = () =>
      hook.result.current.messages.map((row) => [row.id, row.localId]);
    const expected = [
      [published.id, local.pendingId],
      [independent.id, undefined],
    ];
    expect(shown()).toEqual(expected);
    expect(store.connection.retireDeliveredPosts).not.toHaveBeenCalled();
    const first = server("earlier", 1, {
      rootId,
      pendingPostId: local.pendingId,
    });
    hook.rerender({ ...props, history: [published, first] });
    expect(shown()).toEqual([
      [first.id, local.pendingId],
      [published.id, undefined],
    ]);
    hook.rerender({ ...props, history: [independent, published] });
    store.saved[0] = { ...local, confirmedPostId: confirmed.id };
    await act(async () => {
      commit(true);
      await send.completion;
    });
    expect(delivery.isPostSending(local)).toBe(false);
    expect(shown()).toEqual(expected);
  },
);

test.each([
  "history",
  "expanded history",
  "collapsed history",
  "published collapse history",
  "outgoing button history",
  "outgoing open history",
  "published expanded history",
  "retry leaves",
  "button next day",
  "move next day",
  "response",
  "reopen",
  "stored",
  "replaced",
  "next day",
])("the focused link survives receipt persistence (%s)", async (first) => {
  const tomorrow = first.endsWith("next day");
  const outgoingOpen = first === "outgoing open history";
  const publishedExpanded = first === "published expanded history";
  const button =
    (tomorrow && first !== "next day") ||
    first === "outgoing button history" ||
    publishedExpanded;
  const keepCollapsed = first === "published collapse history";
  const overflow =
    outgoingOpen ||
    publishedExpanded ||
    tomorrow ||
    first === "expanded history" ||
    first === "outgoing button history" ||
    first === "collapsed history" ||
    keepCollapsed;
  const url = "https://example.com/next";
  const { local, store, send, respond, confirmed, commit } = await holdDelivery(
    null,
    url,
  );
  const timeline = (...posts: LocalChannelWindow["posts"]) => (
    <PublishedLinkNavigation
      value={{ serverUrl: "https://chat.example.com", open: vi.fn() }}
    >
      <ConversationTimeline
        {...view}
        offline={false}
        page={page(...posts)}
        connection={store.connection}
      />
    </PublishedLinkNavigation>
  );
  const published = server(confirmed.id, tomorrow ? 86400002 : 2, {
    message: local.message,
  });
  let release!: (rows: PendingPost[]) => void;
  if (first === "reopen") {
    await act(async () => respond(confirmed));
    store.connection.readPendingPosts.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
  }
  if (overflow) {
    const bounds = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("post-body-disclosure-content"))
          return new DOMRect(0, 0, 500, 1300);
        if (this.classList.contains("post-body-disclosure-viewport"))
          return new DOMRect(
            0,
            0,
            500,
            this.hasAttribute("data-folded") ? 400 : 1300,
          );
        if (this.tagName === "A") return new DOMRect(0, 1000, 200, 30);
        return new DOMRect();
      });
    onTestFinished(() => bounds.mockRestore());
  }
  const rendered = render(
    first === "reopen" ? timeline(published) : timeline(),
  );
  if (overflow)
    fireEvent.click(
      await screen.findByRole("button", { name: "Show full message" }),
    );
  const own = await screen.findByRole("link", { name: url });
  if (first === "history") rendered.rerender(timeline(published));
  const link =
    first === "history"
      ? screen.getAllByRole("link", { name: url }).find((item) => item !== own)
      : own;
  if (!link) throw Error("Missing published link");
  const article = link.closest("article");
  if (overflow)
    Object.defineProperty(screen.getByRole("region"), "clientHeight", {
      value: 400,
    });
  if (
    first === "outgoing button history" ||
    first === "collapsed history" ||
    keepCollapsed
  ) {
    rendered.rerender(timeline(published));
    const action = screen.getByRole("button", { name: "Show full message" });
    fireEvent.click(action);
    fireEvent.click(action);
    expect(action.getAttribute("aria-expanded")).toBe("false");
  }
  if (outgoingOpen || publishedExpanded) {
    fireEvent.click(screen.getByRole("button", { name: "Collapse message" }));
    const open = screen.getByRole("button", { name: "Show full message" });
    rendered.rerender(timeline(published));
    const other = screen
      .getAllByRole("button", { name: "Show full message" })
      .find((item) => item !== open);
    if (!other) throw Error("Missing published disclosure");
    fireEvent.click(other);
    (outgoingOpen ? open : other).focus();
  } else if (button)
    screen.getByRole("button", { name: "Collapse message" }).focus();
  else if (!keepCollapsed) link.focus();
  if (first === "expanded history") rendered.rerender(timeline(published));
  if (first === "reopen") await act(async () => release([local]));
  else await act(async () => respond(confirmed));
  if (!first.endsWith("history") && first !== "reopen")
    rendered.rerender(timeline(published));
  const region = screen.getByRole("region");
  if (first === "move next day") region.focus();
  await act(async () => {});
  if (first === "retry leaves") {
    store.saved[0] = { ...local, confirmedPostId: "original" };
    await act(async () => {
      commit(true);
      await send.completion;
      store.changed();
    });
    const outgoing = screen
      .getAllByRole("link", { name: url })
      .find((item) => item !== link);
    expect(outgoing).toBeDefined();
    link.focus();
    rendered.rerender(timeline());
    expect(screen.getByRole("link", { name: url }) === outgoing).toBe(true);
    expect(document.activeElement === link).toBe(false);
    return;
  }
  if (first === "replaced") {
    const original = server("original", 1, {
      message: "https://example.com/original",
      pendingPostId: local.pendingId,
    });
    rendered.rerender(timeline(original));
    const replacement = screen.getByRole("link", { name: original.message });
    expect(replacement.closest("article") === article).toBe(false);
    expect(document.activeElement === replacement).toBe(false);
    await act(async () => {
      commit(true);
      await send.completion;
    });
    return;
  }
  if (first === "stored") {
    const earlier = server("original", 1, {
      message: url,
      pendingPostId: local.pendingId,
    });
    rendered.rerender(timeline(published, earlier));
  }
  const check = () => {
    const links = screen.getAllByRole("link", { name: url });
    expect(links).toHaveLength(first === "stored" ? 2 : 1);
    const target = links.find(
      (item) => item.closest("article")?.dataset.postId === confirmed.id,
    );
    if (keepCollapsed || outgoingOpen) {
      const action = screen.getByRole("button", { name: "Show full message" });
      expect(action.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement === action).toBe(true);
      return;
    }
    if (overflow) {
      expect(
        screen
          .getByRole("button", { name: "Collapse message" })
          .getAttribute("aria-expanded"),
      ).toBe("true");
      expect(target?.closest("[inert]")).toBeNull();
    }
    if (!overflow) {
      expect(target === link).toBe(true);
      expect(target?.closest("article")).toBe(article);
    }
    const focused =
      first === "move next day"
        ? region
        : button
          ? screen.getByRole("button", { name: "Collapse message" })
          : target;
    expect(document.activeElement === focused).toBe(true);
  };
  check();
  store.saved[0] = { ...local, confirmedPostId: confirmed.id };
  await act(async () => {
    commit(true);
    await send.completion;
  });
  check();
});

test("the pending reading anchor stays with the stored original after a retry retires", async () => {
  const { local, store, send, respond, confirmed, commit } =
    await holdDelivery(null);
  const retry = server(confirmed.id, 2, { message: "Retry" });
  const original = server("original", 1, { message: "Original" });
  const props = { ...view, offline: false, connection: store.connection };
  const rendered = render(<ConversationTimeline {...props} page={page()} />);
  await screen.findByText(local.message);
  await act(async () => respond(confirmed));
  rendered.rerender(<ConversationTimeline {...props} page={page(retry)} />);
  const retried = screen.getByText("Retry").closest("article");
  expect(retried?.dataset.localId).toBe(local.pendingId);
  store.saved[0] = { ...local, confirmedPostId: original.id };
  await act(async () => {
    commit(true);
    await send.completion;
  });
  const both = page(retry, original);
  rendered.rerender(<ConversationTimeline {...props} page={both} />);
  await act(async () => {});
  expect(store.saved).toEqual([]);
  expect(
    await store.connection.readPendingPosts.mock.results.at(-1)?.value,
  ).toEqual([]);
  const pane = screen.getByRole("region");
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1200 },
  });
  for (const row of screen.getAllByRole("article")) {
    const top = row === retried ? 720 : 220;
    row.getBoundingClientRect = () =>
      new DOMRect(0, top - pane.scrollTop, 400, 40);
  }
  rendered.rerender(
    <ConversationTimeline
      {...props}
      page={both}
      restoredPosition={{
        requestId: 1,
        place: {
          atBottom: false,
          top: 1,
          anchors: [{ id: local.pendingId, offset: 0, published: false }],
        },
      }}
    />,
  );
  expect(pane.scrollTop).toBe(220);
  expect(retried?.dataset.localId).toBeUndefined();
  expect(screen.getByText("Original").closest("article")?.dataset.localId).toBe(
    local.pendingId,
  );
});

test("a retry above the gap and the original outgoing reply never share an article key", async () => {
  const rootId = "r".repeat(26);
  const { local, store, send, respond, confirmed, commit } =
    await holdDelivery(rootId);
  const props = {
    channelId: local.channelId,
    rootId,
    connection: store.connection,
    userId: "me",
    history: [server("prior", 0, { rootId })],
    placement: "afterGap" as const,
    locale: "en" as const,
    sessionIssue: vi.fn(),
  };
  const hook = renderHook(useConversationOutgoing, { initialProps: props });
  await act(async () => {});
  await act(async () => respond(confirmed));
  const retry = server(confirmed.id, 2, { rootId });
  hook.rerender({ ...props, history: [retry] });
  const rows = () => [
    ...hook.result.current.messages,
    ...hook.result.current.afterGap,
  ];
  const timeline = () => (
    <TimelineDays
      messages={rows()}
      surface="thread"
      locale="en"
      author={() => undefined}
      unknownDate="Unknown"
      boundary={{
        index: hook.result.current.messages.length,
        node: <hr key="gap" />,
      }}
    >
      {(post) => <article key={articleKey(post)}>{post.id}</article>}
    </TimelineDays>
  );
  const rendered = render(timeline());
  expect(rows().map(articleKey)).toEqual([local.pendingId]);
  store.saved[0] = { ...local, confirmedPostId: "original" };
  await act(async () => {
    commit(true);
    await send.completion;
    store.changed();
  });
  expect(rows().map((post) => post.id)).toEqual([retry.id, local.pendingId]);
  const attempt = hook.result.current.afterGap[0];
  hook.rerender({
    ...props,
    history: [{ ...retry, message: "Updated retry" }],
  });
  expect(hook.result.current.messages[0].message).toBe("Updated retry");
  expect(hook.result.current.afterGap[0]).toBe(attempt);
  rendered.rerender(timeline());
  expect(new Set(rows().map(articleKey)).size).toBe(2);
  expect(screen.getAllByRole("article").map((row) => row.textContent)).toEqual(
    rows().map((post) => post.id),
  );
  const original = server("original", 1, {
    rootId,
    pendingPostId: local.pendingId,
  });
  hook.rerender({ ...props, history: [retry, original] });
  expect(rows().map((post) => post.id)).toEqual([original.id, retry.id]);
  rendered.rerender(timeline());
  expect(new Set(rows().map(articleKey)).size).toBe(2);
  expect(screen.getAllByRole("article").map((row) => row.textContent)).toEqual(
    rows().map((post) => post.id),
  );
  await act(async () => {});
  expect(store.saved).toEqual([]);
  expect(rows().map((row) => row.localId)).toEqual([
    local.pendingId,
    undefined,
  ]);
});

test("a confirmed send keeps its reading anchor and row across unrelated history changes", async () => {
  const local = pending(1, { confirmedPostId: "accepted" });
  const store = account([local]);
  const sent = server("accepted", 1);
  const props = {
    ...view,
    connection: store.connection,
    history: [] as LocalChannelWindow["posts"],
    placement: "timeline" as const,
  };
  const hook = renderHook(useConversationOutgoing, { initialProps: props });
  await waitFor(() =>
    expect(hook.result.current.messages[0]?.outgoing).toBeTruthy(),
  );
  hook.rerender({ ...props, history: [sent] });
  await waitFor(() => expect(store.saved).toHaveLength(0));
  const confirmed = hook.result.current.messages[0];
  expect(confirmed.localId).toBe(local.pendingId);
  expect(articleKey(confirmed)).toBe(local.pendingId);
  hook.rerender({ ...props, history: [server("other", 2), sent] });
  expect(hook.result.current.messages[0]).toBe(confirmed);
  const edited = { ...sent, message: "Updated" };
  hook.rerender({ ...props, history: [edited] });
  expect(hook.result.current.messages[0].message).toBe("Updated");
  expect(articleKey(hook.result.current.messages[0])).toBe(local.pendingId);
});

test("a retry joins the older snapshot before the new attempt and receipt are read", async () => {
  const local = pending(1, { message: "Same text" });
  const retry = { ...local, attempt: 2 };
  const { connection, saved } = account([local], true);
  let commit!: (matched: boolean) => void;
  const receipt = new Promise<boolean>((resolve) => {
    commit = resolve;
  });
  const write = vi.fn().mockResolvedValueOnce(retry).mockReturnValue(receipt);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: write });
  const id = "p".repeat(26);
  const delivery = accountDelivery(
    1,
    (fn) => fn(),
    {
      createPost: async () => ({
        id,
        userId: "me",
        channelId: local.channelId,
        rootId: "",
        deleteAt: 0,
      }),
    },
    "me",
    createPostActivity(),
    vi.fn(),
    vi.fn(),
  );
  connection.getOutgoingPostState = delivery.getOutgoingPostState;
  connection.subscribeToPostActivity.mockImplementation(
    delivery.subscribeToPostActivity,
  );
  connection.resendPost.mockImplementation(delivery.resendPost);
  render(
    <ConversationTimeline
      {...view}
      offline={false}
      page={page(
        server(id, 2, { message: local.message }),
        server("another", 2, { message: local.message }),
      )}
      connection={connection}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Send again" }));
  let release!: (rows: PendingPost[]) => void;
  connection.readPendingPosts.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Send anyway" }));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(connection.readPendingPosts).toHaveBeenCalledTimes(2);
  expect(screen.getAllByText(local.message)).toHaveLength(2);
  expect(connection.retireDeliveredPosts).not.toHaveBeenCalled();
  saved[0] = retry;
  await act(async () => release(saved));
  expect(screen.getAllByText(local.message)).toHaveLength(2);
  saved[0] = { ...retry, confirmedPostId: id };
  await act(async () => commit(true));
  expect(screen.getAllByText(local.message)).toHaveLength(2);
});

test.each(["quick", "slow", "refused"] as const)(
  "shows a clock only after three seconds of an active request (%s)",
  async (outcome) => {
    vi.useFakeTimers();
    try {
      const local = pending(1, { message: "Первое из трёх" });
      const store = account([local], true);
      const activity = createPostActivity();
      const attempt = activity.start(local);
      store.connection.subscribeToPostActivity.mockImplementation(
        activity.subscribe,
      );
      store.connection.getOutgoingPostState = (post) =>
        outgoingRowState(post, activity.current(post), true);
      await act(async () => {
        render(
          <ConversationTimeline
            {...view}
            page={page()}
            connection={store.connection}
          />,
        );
      });
      const row = screen.getByText(local.message).closest("article");
      const header = row?.querySelector(".timeline-author-line");
      expect(header?.querySelector("time")).toBeTruthy();
      const clock = () => screen.queryByRole("img", { name: "Sending…" });
      expect(clock()).toBeNull();
      act(() => vi.advanceTimersByTime(2999));
      expect(clock()).toBeNull();
      if (outcome === "slow") {
        act(() => vi.advanceTimersByTime(1));
        expect(clock()?.closest("article")).toBe(row);
        expect(row?.querySelector('[role="status"]')).toBeNull();
      }
      store.saved[0] =
        outcome === "refused"
          ? {
              ...local,
              refusal: { status: 403, code: "forbidden", message: "Read only" },
            }
          : { ...local, confirmedPostId: "accepted" };
      let readReceipt!: (records: PendingPost[]) => void;
      store.connection.readPendingPosts.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            readReceipt = resolve;
          }),
      );
      act(() => attempt.release());
      act(() => vi.advanceTimersByTime(3000));
      expect(clock()).toBeNull();
      expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
      await act(async () => readReceipt(store.saved));
      expect(clock()).toBeNull();
      expect(row?.querySelector(".timeline-author-line")).toBe(header);
      if (outcome === "refused")
        expect(screen.getByText(/Read only/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  },
);

test.each([true, false])(
  "preserves the sending row through receipt refresh (accepted=%s)",
  async (accepted) => {
    const url = "https://example.com/next";
    const local = pending(2, { message: `**Next message** ${url}` });
    const previous = server("previous", 1, {
      displayPriority: "standard",
      fromWebhook: false,
      aiAttribution: { kind: "none" },
    });
    const store = account([local], true);
    const request = new AbortController();
    const attempt = {
      startedAt: performance.now() - 3_000,
      finished: request.signal,
    };
    let sending = true;
    store.connection.getOutgoingPostState = (post) =>
      outgoingRowState(post, sending ? attempt : undefined, true);
    const props = {
      ...view,
      author: () => ({ name: "Ada", isBot: false }),
      page: page(previous),
      connection: store.connection,
    };
    const navigation = { serverUrl: "https://chat.example.com", open: vi.fn() };
    function timeline(page = props.page) {
      return (
        <PublishedLinkNavigation value={navigation}>
          <ConversationTimeline {...props} page={page} />
        </PublishedLinkNavigation>
      );
    }
    const rendered = render(timeline());
    const indicator = await screen.findByRole("img", { name: "Sending…" });
    const row = indicator.closest("article");
    expect(row?.hasAttribute("data-continuation")).toBe(true);
    const link = screen.getByRole("link", { name: url });
    expect(link.closest("article")).toBe(row);
    expect(screen.getByText("Next message").tagName).toBe("STRONG");
    fireEvent.click(link);
    expect(navigation.open).toHaveBeenCalledWith(url, link);
    expect(indicator.closest(".timeline-sending")?.parentElement).toBe(row);

    // The request finished but the database read for that event is still in flight.
    let finish!: (records: PendingPost[]) => void;
    store.connection.readPendingPosts.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    sending = false;
    act(() => {
      request.abort();
      store.changed();
    });
    rendered.rerender(timeline());
    expect(screen.queryByRole("img", { name: "Sending…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();

    const receipt = { ...local, confirmedPostId: accepted ? "accepted" : null };
    store.saved[0] = receipt;
    await act(async () => finish([receipt]));
    if (!accepted) {
      expect(
        screen.getByRole("button", { name: "Send again" }).closest("article"),
      ).toBe(row);
      expect(row?.hasAttribute("data-continuation")).toBe(false);
      expect(screen.getByText(local.message)).toBeTruthy();
      return;
    }
    expect(row?.hasAttribute("data-continuation")).toBe(true);
    expect(screen.queryByRole("img", { name: "Sending…" })).toBeNull();
    expect(screen.getByRole("link", { name: url })).toBe(link);
    link.focus();
    rendered.rerender(
      timeline(
        page(
          { ...previous, id: "accepted", message: local.message, createAt: 2 },
          previous,
        ),
      ),
    );
    expect(screen.getByRole("link", { name: url })).toBe(link);
    expect(document.activeElement).toBe(link);
    expect(link.closest("article")).toBe(row);
    expect(row?.hasAttribute("data-continuation")).toBe(true);
  },
);

test("joins an own history update to its receipt before painting it beside the local row", async () => {
  const local = pending(2, { message: "Same message" });
  const store = account([local], true);
  let saving = true;
  store.connection.getOutgoingPostState = (post) =>
    outgoingRowState(
      post,
      saving
        ? { startedAt: 0, finished: new AbortController().signal }
        : undefined,
      true,
    );
  const props = {
    ...view,
    page: page(server("first", 1)),
    connection: store.connection,
  };
  const rendered = render(<ConversationTimeline {...props} />);
  const outgoing = (await screen.findByText(local.message)).closest("article");
  let finish!: (records: PendingPost[]) => void;
  store.connection.readPendingPosts.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const canonical = server("receipt", 2, {
    message: local.message,
    pendingPostId: local.pendingId,
  });
  const other = server("other", 3, { userId: "peer", message: "Peer message" });
  const own = server("second-device", 4, { message: "Another device" });
  const older = server("older", 0, { message: "Older own post" });
  rendered.rerender(
    <ConversationTimeline
      {...props}
      page={page(own, other, canonical, ...props.page.posts, older)}
    />,
  );
  expect(screen.getByText("Peer message")).toBeTruthy();
  expect(screen.getByText("Another device")).toBeTruthy();
  expect(screen.getByText("Older own post")).toBeTruthy();
  expect(screen.getByText(local.message).closest("article")).toBe(outgoing);
  await act(async () => finish([local]));
  expect(screen.getByText(local.message).closest("article")).toBe(outgoing);
  saving = false;
  store.saved[0] = { ...local, confirmedPostId: canonical.id };
  await act(async () => store.changed());
  expect(
    screen.getByText(local.message).closest("article")?.dataset.postId,
  ).toBe(canonical.id);
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
});

test("restores native status, retires only a matched canonical post and ignores a late response from the previous room", async () => {
  const store = account([
    pending(3, { message: "**local copy**", confirmedPostId: "canonical" }),
    pending(2, { message: "still uncertain" }),
    pending(1, { channelId: "other", message: "other room" }),
  ]);
  let finish!: (value: PendingPost[]) => void;
  const active = render(
    <ConversationTimeline {...view} connection={store.connection} />,
  );
  const deliveredCopy = await screen.findByText("local copy");
  const outgoing = deliveredCopy.closest("article");
  expect(deliveredCopy.tagName).toBe("STRONG");
  active.rerender(
    <ConversationTimeline
      {...view}
      connection={store.connection}
      page={page(
        server("canonical", 3, {
          message: "**server copy**",
          messageSource: "Original before formatting",
        }),
      )}
    />,
  );
  const delivered = await screen.findByText("server copy");
  expect(delivered.tagName).toBe("STRONG");
  expect(delivered.closest("article")).toBe(outgoing);
  expect(screen.queryByText("Original before formatting")).toBeNull();
  await waitFor(() =>
    expect(store.saved.some((p) => p.confirmedPostId === "canonical")).toBe(
      false,
    ),
  );
  await act(async () => store.changed());
  expect(screen.getByText("server copy").closest("article")).toBe(outgoing);
  expect(screen.queryByText("local copy")).toBeNull();
  expect(store.connection.retireDeliveredPosts).toHaveBeenCalledWith([
    "canonical",
  ]);
  store.connection.readPendingPosts.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() => store.changed());
  active.rerender(
    <ConversationTimeline
      {...view}
      connection={store.connection}
      channelId="other"
    />,
  );
  expect(screen.queryByText("still uncertain")).toBeNull();
  await screen.findByText("other room");
  await act(async () => finish([pending(2, { message: "stale result" })]));
  expect(screen.queryByText("stale result")).toBeNull();
  expect(store.connection.subscribeToPostActivity).toHaveBeenLastCalledWith(
    { channelId: "other", rootId: undefined },
    expect.any(Function),
  );
});

test("storage failure can be retried and loss of the session clears visible local text", async () => {
  const store = account([pending(1, { message: "restore me" })]);
  store.connection.readPendingPosts.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  const sessionIssue = vi.fn();
  render(
    <ConversationTimeline
      {...view}
      connection={store.connection}
      sessionIssue={sessionIssue}
    />,
  );
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("restore me");
  store.connection.readPendingPosts.mockRejectedValueOnce(
    "session_unavailable",
  );
  act(() => store.changed());
  await waitFor(() => expect(sessionIssue).toHaveBeenCalledWith("session"));
  expect(screen.queryByText("restore me")).toBeNull();
});

test("distinguishes an active send, a definite refusal, an uncertain retry and a previous sign-in", () => {
  const refusal = {
    status: 403,
    code: "api.context.permissions.app_error",
    message: "server diagnostic",
  };
  const attempt = { startedAt: 0, finished: new AbortController().signal };
  const label = (post: PendingPost, sending = false) =>
    outgoingDescription(
      outgoingRowState(post, sending ? attempt : undefined, true),
      "ru",
    );
  expect(label(pending(1), true)).toBeNull();
  expect(label(pending(1, { refusal }))).toEqual({
    title: "Не отправлено.",
    detail: "Нет права писать в этот канал.",
  });
  expect(label(pending(1, { retryRefusal: refusal }))?.detail).toContain(
    "Первая отправка могла дойти",
  );
  expect(label(pending(1, { previousLogin: true }))?.detail).toContain(
    "могло дойти до повторного входа",
  );
  expect(label(pending(1, { confirmedPostId: "server" }))).toBeNull();
});

const feedbackAccount = {
  lifetime: new AbortController().signal,
  getSavedPostState: vi.fn(),
  getSavedPostPresentation: vi.fn(),
  isSavedPostPending: vi.fn(),
  subscribeToSavedPostState: () => () => {},
  setPostSaved: vi.fn(),
};

function TimelineFeedback({ children }: PropsWithChildren) {
  const { setActiveRoutes, report, notice, announcement } =
    useWorkspaceFeedback(feedbackAccount, "team");
  useLayoutEffect(() => setActiveRoutes(["timeline"]), [setActiveRoutes]);
  const scope = usePostActionScope(
    "timeline",
    "https://chat.example.test",
    "team",
    "me",
    "en",
    true,
    feedbackAccount,
    true,
    () => {},
    report,
  );
  return (
    <PostActionScope value={scope}>
      {children}
      <WorkspaceFeedback notice={notice} announcement={announcement} />
    </PostActionScope>
  );
}

test.skipIf(isAndroid)(
  "copies the shown text on desktop including line breaks from an earlier login without network",
  async () => {
    const message = "first line\n**second** 🐻";
    const clipboard = {
      writeText: vi
        .fn()
        .mockRejectedValueOnce(new Error("system clipboard"))
        .mockResolvedValue(undefined),
    };
    vi.stubGlobal("navigator", { clipboard, onLine: false });
    const store = account([pending(7, { message, previousLogin: true })]);
    render(<ConversationTimeline {...view} connection={store.connection} />, {
      wrapper: TimelineFeedback,
    });
    const button = await screen.findByRole("button", { name: "Copy text" });
    fireEvent.click(button);
    await screen.findByText("Couldn’t copy the text.");
    fireEvent.click(button);
    expect(
      (await screen.findByText("Text copied.")).closest(
        ".workspace-announcement",
      ),
    ).toBeTruthy();
    expect(clipboard.writeText).toHaveBeenCalledWith(message);
    expect(store.connection.dismissPendingPost).not.toHaveBeenCalled();
    expect(store.saved).toHaveLength(1);
  },
);

test.runIf(isAndroid)(
  "keeps an earlier-login attempt visible without offering copy before a clipboard grant",
  async () => {
    const store = account([
      pending(7, { message: "Previous login", previousLogin: true }),
    ]);
    render(<ConversationTimeline {...view} connection={store.connection} />, {
      wrapper: TimelineFeedback,
    });
    await screen.findByText("Previous login");
    expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  },
);

test("removes just the observed attempt, refreshes offline and returns keyboard focus to this timeline", async () => {
  const store = account([pending(8, { message: "local only" })]);
  render(<ConversationTimeline {...view} connection={store.connection} />, {
    wrapper: TimelineFeedback,
  });
  const button = await screen.findByRole("button", { name: "Remove" });
  button.focus();
  fireEvent.click(button);
  await screen.findByText("Message removed from this device.");
  await waitFor(() => expect(screen.queryByText("local only")).toBeNull());
  expect(store.connection.dismissPendingPost).toHaveBeenCalledExactlyOnceWith({
    pendingId: "pending-8",
    attempt: 1,
  });
  expect(document.activeElement).toBe(
    screen.getByRole("region", { name: "Channel messages" }),
  );
  expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
});

test("reloads a newer attempt after a stale removal and leaves failed storage actionable", async () => {
  const store = account([pending(9, { message: "old row" })]);
  render(<ConversationTimeline {...view} connection={store.connection} />, {
    wrapper: TimelineFeedback,
  });
  const button = await screen.findByRole("button", { name: "Remove" });
  store.connection.dismissPendingPost.mockRejectedValueOnce(
    "history_storage_unavailable",
  );
  fireEvent.click(button);
  await screen.findByText("Couldn’t remove this message from the device.");
  store.saved[0] = {
    ...store.saved[0],
    attempt: 2,
    message: "changed elsewhere",
  };
  fireEvent.click(button);
  await screen.findByText("The outgoing message has changed.");
  await screen.findByText("changed elsewhere");
  expect(store.saved).toHaveLength(1);
  expect(store.connection.dismissPendingPost).toHaveBeenLastCalledWith({
    pendingId: "pending-9",
    attempt: 1,
  });
});

test("a late removal reply cannot announce or focus in a different conversation", async () => {
  const store = account([pending(10)]);
  let finish!: (removed: boolean) => void;
  store.connection.dismissPendingPost.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const current = render(
    <ConversationTimeline {...view} connection={store.connection} />,
    { wrapper: TimelineFeedback },
  );
  const button = await screen.findByRole("button", { name: "Remove" });
  button.focus();
  fireEvent.click(button);
  fireEvent.click(button);
  current.rerender(
    <ConversationTimeline
      {...view}
      channelId="moved"
      connection={store.connection}
    />,
  );
  await act(async () => finish(true));
  expect(store.connection.dismissPendingPost).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Message removed from this device.")).toBeNull();
});

test("only an explicit second click retries the displayed attempt; cancellation restores focus", async () => {
  const store = account([pending(11)], true);
  render(
    <ConversationTimeline
      {...view}
      offline={false}
      connection={store.connection}
    />,
    { wrapper: TimelineFeedback },
  );
  const repeat = () => screen.getByRole("button", { name: "Send again" });
  fireEvent.click(await screen.findByRole("button", { name: "Send again" }));
  const confirm = () => screen.getByRole("button", { name: "Send anyway" });
  expect(document.activeElement).toBe(confirm());
  expect(
    document.getElementById(confirm().getAttribute("aria-describedby") ?? "")
      ?.textContent,
  ).toMatch(/duplicate/);
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  fireEvent.keyDown(confirm(), { key: "Escape" });
  expect(document.activeElement).toBe(repeat());
  fireEvent.click(repeat());
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(repeat());
  expect(store.connection.resendPost).not.toHaveBeenCalled();
  fireEvent.click(repeat());
  const button = confirm();
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText("The outgoing message has changed.");
  expect(store.connection.resendPost).toHaveBeenCalledExactlyOnceWith(
    { pendingId: "pending-11", attempt: 1 },
    { kind: "despiteUnknownDelivery" },
  );
  expect(document.activeElement).toBe(repeat().closest("article"));
});

test("going offline during confirmation prevents dispatch; a replaced attempt needs fresh confirmation", async () => {
  const store = account([pending(12)], true);
  let online = true;
  store.connection.getOutgoingPostState = (post) =>
    outgoingRowState(post, undefined, online);
  render(<ConversationTimeline {...view} connection={store.connection} />, {
    wrapper: TimelineFeedback,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Send again" }));
  online = false;
  act(() => store.changed());
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Send anyway" })
        .getAttribute("aria-disabled"),
    ).toBe("true"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Send anyway" }));
  online = true;
  store.saved[0] = { ...store.saved[0], attempt: 2 };
  act(() => store.changed());
  await screen.findByRole("button", { name: "Send again" });
  expect(screen.queryByRole("button", { name: "Send anyway" })).toBeNull();
  expect(store.connection.resendPost).not.toHaveBeenCalled();
});

test("a late retry completion leaves the new conversation alone", async () => {
  const store = account([pending(13)], true);
  let finish!: () => void;
  store.connection.resendPost.mockResolvedValueOnce({
    kind: "sending",
    post: pending(13, { attempt: 2 }),
    completion: new Promise((resolve) => {
      finish = () => resolve({ kind: "unauthorized" });
    }),
  });
  const sessionIssue = vi.fn();
  const current = render(
    <ConversationTimeline
      {...view}
      connection={store.connection}
      sessionIssue={sessionIssue}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Send again" }));
  fireEvent.click(screen.getByRole("button", { name: "Send anyway" }));
  current.rerender(
    <ConversationTimeline
      {...view}
      channelId="moved"
      connection={store.connection}
      sessionIssue={sessionIssue}
    />,
  );
  await act(async () => finish());
  expect(sessionIssue).not.toHaveBeenCalled();
  expect(screen.queryByText("The outgoing message has changed.")).toBeNull();
});

test("keeps own thread attempts beyond the gap until their canonical rows are visible and stored", async () => {
  const rootId = "thread";
  const sending = pending(2, { rootId });
  const other = pending(3, { rootId });
  const unrelated = pending(1, { rootId: "other" });
  const store = account([other, sending, unrelated]);
  const persisted =
    store.connection.retireDeliveredPosts.getMockImplementation();
  if (!persisted) throw Error("Expected native receipt fixture");
  let stored = false;
  store.connection.retireDeliveredPosts.mockImplementation((ids) =>
    stored ? persisted(ids) : Promise.resolve(0),
  );
  const first = server("before", 1, { rootId });
  const confirmed = server("delivered", 2, { rootId });
  const props = {
    channelId: "general",
    rootId,
    connection: store.connection,
    userId: "me",
    history: [first],
    placement: "afterGap" as OutgoingPlacement,
    locale: "en" as const,
    sessionIssue: vi.fn(),
  };
  const hook = renderHook(useConversationOutgoing, { initialProps: props });
  const shown = () => ({
    timeline: hook.result.current.messages.map((p) => p.id),
    beyond: hook.result.current.afterGap.map((p) => p.id),
  });

  await waitFor(() =>
    expect(shown()).toEqual({
      timeline: ["before"],
      beyond: ["pending-2", "pending-3"],
    }),
  );
  expect(store.connection.subscribeToPostActivity).toHaveBeenCalledWith(
    { channelId: "general", rootId },
    expect.any(Function),
  );
  sending.confirmedPostId = confirmed.id;
  await act(async () => store.changed());
  expect(shown().beyond).toEqual(["pending-2", "pending-3"]);
  expect(store.connection.retireDeliveredPosts).not.toHaveBeenCalled();

  // A matching receipt alone does not identify another author's row.
  hook.rerender({
    ...props,
    history: [{ ...confirmed, userId: "peer" }, first],
  });
  expect(shown().beyond).toEqual(["pending-2", "pending-3"]);
  expect(store.connection.retireDeliveredPosts).not.toHaveBeenCalled();
  hook.rerender({ ...props, history: [confirmed, first] });
  await waitFor(() =>
    expect(store.connection.retireDeliveredPosts).toHaveBeenCalledWith([
      "delivered",
    ]),
  );
  expect(shown()).toEqual({
    timeline: ["before", "delivered"],
    beyond: ["pending-3"],
  });
  expect(hook.result.current.messages[1]?.localId).toBe("pending-2");
  expect(store.saved).toContain(sending);

  // Leaving the in-memory page before SQLite has the row restores the local copy.
  hook.rerender(props);
  expect(shown().beyond).toEqual(["pending-2", "pending-3"]);
  stored = true;
  hook.rerender({
    ...props,
    placement: "timeline",
    history: [confirmed, first],
  });
  await waitFor(() => expect(store.saved).not.toContain(sending));
  expect(shown()).toEqual({
    timeline: ["before", "delivered", "pending-3"],
    beyond: [],
  });
  expect(store.saved).toEqual([other, unrelated]);
});

test("disabling thread delivery hides attempts immediately, ignores an old read, and retains the selected canonical reply", async () => {
  const rootId = "room-thread";
  const record = pending(1, { rootId });
  const store = account([record]);
  const focus = server("focus", 5, { rootId });
  const props = {
    channelId: "general",
    rootId,
    connection: store.connection,
    userId: "me",
    history: [focus],
    placement: "afterGap" as const,
    locale: "en" as const,
    sessionIssue: vi.fn(),
    enabled: false,
  };
  const hook = renderHook(useConversationOutgoing, { initialProps: props });
  expect(hook.result.current.messages).toEqual([focus]);
  expect(store.connection.subscribeToPostActivity).not.toHaveBeenCalled();
  hook.rerender({ ...props, enabled: true });
  await waitFor(() => expect(hook.result.current.afterGap).toHaveLength(1));
  let finish!: (rows: PendingPost[]) => void;
  store.connection.readPendingPosts.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() => store.changed());
  hook.rerender(props);
  expect(hook.result.current.messages).toEqual([focus]);
  expect(hook.result.current.afterGap).toHaveLength(0);
  await act(async () => finish([record]));
  expect(hook.result.current.afterGap).toHaveLength(0);
});
