import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { publishFollowedThreads } from "../mattermost/account-followed-threads.ts";
import { createChannelHistoryChanges } from "../mattermost/channel-history-changes.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { inspectPostTarget } from "./inspect-post-target.ts";
import { ThreadInboxPane } from "./ThreadInboxPane.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import {
  type ThreadInboxRow,
  useWorkspaceThreadInbox,
} from "./use-workspace-thread-inbox.ts";

vi.mock("./inspect-post-target.ts");

const team = "t".repeat(26);
const root: LocalPost = {
  id: "r".repeat(26),
  channelId: "c".repeat(26),
  userId: "u".repeat(26),
  rootId: null,
  message: "Previously readable root",
  messageSource: null,
  createAt: 1,
  updateAt: 1,
  editAt: 0,
  type: "",
  hashtags: "",
  isPinned: false,
};
const row: ThreadInboxRow = {
  id: root.id,
  post: root,
  participantIds: [],
  replyCount: 1,
  lastReplyAt: 2,
  lastViewedAt: 0,
  unreadReplies: 1,
  unreadMentions: 0,
  isUrgent: false,
};

test("a paused inbox lets ordered delivery continue before the list returns", async () => {
  const read = vi.fn().mockResolvedValue({ items: [row], nextBefore: null });
  const account = {
    publishFollowedThreads,
    readFollowedThreads: read,
    readFollowedThreadTotals: async () => ({
      total: 1,
      totalUnreadThreads: 1,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    }),
    subscribeToChannelHistory: () => () => {},
  } as unknown as WorkspaceConnection;
  const issue = vi.fn();
  const { result } = renderHook(() =>
    useWorkspaceThreadInbox(account, team, true, true, issue),
  );
  await act(async () => {
    result.current.show();
  });
  act(() => result.current.pause());
  expect(result.current.visible).toBe(false);
  const finished = vi.fn();
  let release!: () => void;
  read.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { items: [], nextBefore: null };
  });
  const delivery = new AbortController();
  await act(async () => {
    void result.current.model?.refreshReadState(delivery.signal).then(finished);
  });
  expect(finished).toHaveBeenCalledOnce();
  await act(async () => release());
  expect(result.current.state?.page.rows).toEqual([]);
  expect(result.current.paused).toBe(true);
});

test.each(["pause", "close", "quiet return"] as const)(
  "reopening Threads reuses the hidden list and its membership together after %s",
  async (leave) => {
    const read = vi.fn().mockResolvedValue({ items: [row], nextBefore: null });
    const totals = vi.fn().mockResolvedValue({
      total: 1,
      totalUnreadThreads: 1,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    });
    const account = {
      publishFollowedThreads,
      readFollowedThreads: read,
      readFollowedThreadTotals: totals,
      subscribeToChannelHistory: () => () => {},
    } as unknown as WorkspaceConnection;
    const issue = vi.fn();
    const { result } = renderHook(() =>
      useWorkspaceThreadInbox(account, team, true, true, issue),
    );
    await act(async () => {});
    await act(async () => {
      result.current.show();
    });
    act(() => result.current[leave === "quiet return" ? "close" : leave]());
    if (leave !== "quiet return")
      await act(async () => {
        await result.current.model?.refreshReadState();
      });
    expect(result.current.model?.hasCurrentMembership(row)).toBe(true);
    read.mockClear();
    totals.mockClear();
    await act(async () => {
      result.current.show();
    });
    expect(read).not.toHaveBeenCalled();
    expect(totals).not.toHaveBeenCalled();
    expect(result.current.model?.hasCurrentMembership(row)).toBe(true);
  },
);

test("disconnect cancels the hidden page started by a local follow", async () => {
  const read = vi.fn().mockResolvedValue({ items: [], nextBefore: null });
  const totals = vi.fn().mockResolvedValue({
    total: 1,
    totalUnreadThreads: 1,
    totalUnreadMentions: 0,
    totalUnreadUrgentMentions: 0,
  });
  const account = {
    publishFollowedThreads,
    readFollowedThreads: read,
    readFollowedThreadTotals: totals,
    subscribeToChannelHistory: () => () => {},
  } as unknown as WorkspaceConnection;
  const issue = vi.fn();
  const { result, rerender } = renderHook(
    (online: boolean) =>
      useWorkspaceThreadInbox(account, team, true, online, issue),
    { initialProps: true },
  );
  await waitFor(() => expect(result.current.state?.page.status).toBe("ready"));
  let finish!: (value: unknown) => void;
  read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => result.current.confirmFollowing(row.id, true));
  expect(read).toHaveBeenCalledTimes(2);
  const signal = read.mock.calls[1][1];
  rerender(false);
  expect(signal.aborted).toBe(true);
  await act(async () => finish({ items: [row], nextBefore: null }));
  expect(result.current.state?.page.rows).toEqual([]);
});

test.each(["account", "team"])(
  "offline return retains the active scope and a new %s has no previous rows",
  async (boundary) => {
    const read = vi.fn().mockResolvedValue({ items: [row], nextBefore: null });
    const totals = async () => ({
      total: 1,
      totalUnreadThreads: 1,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    });
    const account = {
      publishFollowedThreads,
      readFollowedThreads: read,
      readFollowedThreadTotals: totals,
      subscribeToChannelHistory: () => () => {},
    } as unknown as WorkspaceConnection;
    const sessionIssue = vi.fn();
    const mounted = renderHook(
      ({ connection, teamId, online }) =>
        useWorkspaceThreadInbox(connection, teamId, true, online, sessionIssue),
      { initialProps: { connection: account, teamId: team, online: true } },
    );
    act(() => mounted.result.current.show());
    await waitFor(() =>
      expect(mounted.result.current.state?.page.rows).toEqual([row]),
    );
    act(() => mounted.result.current.close());
    mounted.rerender({ connection: account, teamId: team, online: false });
    act(() => mounted.result.current.show());
    expect(mounted.result.current.state?.page.rows).toEqual([row]);
    await waitFor(() =>
      expect(mounted.result.current.state?.page.status).toBe("network"),
    );
    expect(read).toHaveBeenCalledOnce();
    const former = mounted.result.current.model;
    mounted.rerender({
      connection: boundary === "account" ? { ...account } : account,
      teamId: boundary === "team" ? "x".repeat(26) : team,
      online: false,
    });
    expect(former?.getSnapshot().closed).toBe(true);
    act(() => mounted.result.current.show());
    await waitFor(() =>
      expect(mounted.result.current.state?.page.status).toBe("network"),
    );
    expect(mounted.result.current.state?.page.rows).toBeNull();
    expect(mounted.result.current.selection).toBeNull();
    expect(read).toHaveBeenCalledOnce();
  },
);

test.each(["request", "list"])(
  "a warm thread loses its retained data and registration when %s revokes access",
  async (source) => {
    const account = {
      publishFollowedThreads,
      readFollowedThreads: async () => ({ items: [row], nextBefore: null }),
      readFollowedThreadTotals: async () => ({
        total: 1,
        totalUnreadThreads: 1,
        totalUnreadMentions: 0,
        totalUnreadUrgentMentions: 0,
      }),
      subscribeToChannelHistory: () => () => {},
    } as unknown as WorkspaceConnection;
    type Target = Awaited<ReturnType<typeof inspectPostTarget>>;
    let resolve!: (target: Target) => void;
    let reject!: (error: unknown) => void;
    const pending = new Promise<Target>((accept, cancel) => {
      resolve = accept;
      reject = cancel;
    });
    const inspect = vi.mocked(inspectPostTarget).mockReturnValueOnce(pending);
    const onSessionIssue = vi.fn();
    const capture = vi.fn();
    const { result } = renderHook(() =>
      useWorkspaceThreadInbox(account, team, true, true, onSessionIssue),
    );
    act(() => result.current.show());
    await waitFor(() =>
      expect(result.current.state?.page.status).toBe("ready"),
    );
    const model = result.current.model;
    if (!model) throw Error("The thread inbox did not open.");
    const reply = {
      ...root,
      id: "p".repeat(26),
      rootId: root.id,
      message: "Read in the former window",
    };
    act(() => {
      model.rememberPlace({
        channelId: root.channelId,
        rootId: root.id,
        rootCreatedAt: root.createAt,
        place: { id: reply.id, top: 15, atEnd: false },
      });
      void result.current.choose(row);
      result.current.registerWindow(root.id, capture);
    });
    expect(result.current.selection?.parked?.place.id).toBe(reply.id);
    act(() => result.current.localRead(root.id, true));
    const signal = inspect.mock.lastCall?.[3];
    expect(signal?.aborted).toBe(false);

    if (source === "request") {
      await act(async () =>
        reject(new ResponseError(new Response(null, { status: 403 }))),
      );
    } else act(() => model.revokeRoot(root.id));

    const denial = {
      id: root.id,
      issue: "forbidden",
      retainedAccessRevoked: true,
    };
    expect(result.current.selection).toEqual(denial);
    expect(model.readingPlace(root.channelId, root.id)).toBeUndefined();
    expect(signal?.aborted).toBe(true);
    expect(onSessionIssue).not.toHaveBeenCalled();
    if (source === "list") {
      await act(async () =>
        resolve({
          kind: "ready",
          teamId: team,
          channelId: root.channelId,
          postId: root.id,
          rootId: null,
          post: root,
        }),
      );
      expect(result.current.selection).toEqual(denial);
    }
    act(() => result.current.closeThread());
    expect(capture).not.toHaveBeenCalled();
  },
);

test.each(["root", "channel"] as const)(
  "revoking the %s retires a staged selection and permits a later reopening",
  async (denied) => {
    const b = {
      ...row,
      id: "b".repeat(26),
      post: { ...root, id: "b".repeat(26), channelId: "d".repeat(26) },
    };
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const account = {
      publishFollowedThreads,
      readFollowedThreads: async () => ({ items: [row, b], nextBefore: null }),
      readFollowedThreadTotals: async () => ({
        total: 2,
        totalUnreadThreads: 2,
        totalUnreadMentions: 0,
        totalUnreadUrgentMentions: 0,
      }),
      subscribeToChannelHistory: () => () => {},
      async readThreadWindow() {
        await held;
        return {
          kind: "ready",
          root: b.post,
          replies: [],
          up: { kind: "end" },
          down: { kind: "end" },
        };
      },
    } as unknown as WorkspaceConnection;
    const inspect = vi
      .mocked(inspectPostTarget)
      .mockImplementationOnce(async () => ({
        kind: "ready",
        teamId: team,
        channelId: root.channelId,
        postId: root.id,
        rootId: null,
        post: root,
      }));
    const issue = vi.fn();
    const { result } = renderHook(() =>
      useWorkspaceThreadInbox(account, team, true, true, issue),
    );
    act(() => result.current.show());
    await waitFor(() =>
      expect(result.current.state?.page.status).toBe("ready"),
    );
    await act(async () => {
      await result.current.choose(row);
    });
    const present = vi.fn();
    act(() => {
      void result.current.choose(b, undefined, present);
    });
    act(() => {
      if (denied === "root") result.current.model?.revokeRoot(b.id);
      else result.current.invalidateChannel(b.post.channelId);
    });
    await act(async () => release());
    expect(result.current.selection?.id).toBe(root.id);
    expect(present).not.toHaveBeenCalled();
    expect(
      inspect.mock.calls.filter(([, a]) => a.kind === "post" && a.id === b.id),
    ).toHaveLength(0);
    await act(async () => {
      await result.current.model?.refreshReadState();
    });
    expect(result.current.model?.isRootUnavailable(b.id)).toBe(false);
    inspect.mockResolvedValueOnce({
      kind: "ready",
      teamId: team,
      channelId: b.post.channelId,
      postId: b.id,
      rootId: null,
      post: b.post,
    });
    await act(async () => {
      await result.current.choose(b, undefined, present);
    });
    expect(result.current.selection?.id).toBe(b.id);
    expect(present).toHaveBeenCalledOnce();
  },
);

test("returning to the section reopens the selected reading and retires it on refusal", async () => {
  let releaseWindow!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseWindow = resolve;
  });
  const account = {
    async readThreadWindow() {
      await held;
      return {
        kind: "ready",
        root,
        replies: [],
        up: { kind: "end" },
        down: { kind: "end" },
      };
    },
    publishFollowedThreads,
    readFollowedThreads: async () => ({ items: [row], nextBefore: null }),
    readFollowedThreadTotals: async () => ({
      total: 1,
      totalUnreadThreads: 1,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    }),
    subscribeToChannelHistory: () => () => {},
  } as unknown as WorkspaceConnection;
  type Target = Awaited<ReturnType<typeof inspectPostTarget>>;
  let acceptOld!: (target: Target) => void;
  let refuseReturn!: (error: unknown) => void;
  const inspect = vi.mocked(inspectPostTarget);
  inspect
    .mockReturnValueOnce(
      new Promise<Target>((resolve) => {
        acceptOld = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise<Target>((_resolve, reject) => {
        refuseReturn = reject;
      }),
    );
  const sessionIssue = vi.fn();
  const { result } = renderHook(() =>
    useWorkspaceThreadInbox(account, team, true, true, sessionIssue),
  );
  act(() => {
    result.current.show();
  });
  await waitFor(() => expect(result.current.state?.page.status).toBe("ready"));
  const model = result.current.model;
  if (!model) throw Error("The thread inbox did not open.");
  const reply = { ...root, id: "p".repeat(26), rootId: root.id };
  const place = { top: 85, offset: -10, id: reply.id, atEnd: false };
  act(() => {
    void result.current.choose(row);
    result.current.registerWindow(root.id, () =>
      model.rememberPlace({
        place,
        channelId: root.channelId,
        rootId: root.id,
        rootCreatedAt: root.createAt,
      }),
    );
  });
  const old = inspect.mock.lastCall?.[3];
  act(() => result.current.close());
  expect(old?.aborted).toBe(true);
  expect(result.current.selection).toBeNull();
  const present = vi.fn();
  act(() => expect(result.current.show(present)).toBe(true));
  expect(result.current.visible).toBe(false);
  expect(present).not.toHaveBeenCalled();
  await act(async () => releaseWindow());
  expect(present).toHaveBeenCalledOnce();
  expect(result.current.selectedId).toBe(root.id);
  expect(result.current.selection?.parked).toMatchObject({
    place,
    rootId: root.id,
  });
  await act(async () =>
    acceptOld({
      kind: "ready",
      teamId: team,
      channelId: root.channelId,
      postId: root.id,
      rootId: null,
      post: root,
    }),
  );
  expect(result.current.selection?.opening).toBe(true);
  act(() => result.current.localRead(root.id, true));
  await act(async () =>
    refuseReturn(new ResponseError(new Response(null, { status: 403 }))),
  );
  expect(result.current.selectedId).toBeUndefined();
  expect(result.current.selection?.issue).toBe("forbidden");
  expect(result.current.selection?.parked).toBeUndefined();
  act(() => result.current.close());
  act(() => expect(result.current.show()).toBe(false));
  await waitFor(() => expect(result.current.state?.page.status).toBe("ready"));
  expect(result.current.selectedId).toBeUndefined();
});

test.each(["same cursor", "moved cursor", "visible opener"])(
  "a signed refresh restarts a canceled Back-to-link page seek with the %s",
  async (change) => {
    const first = { ...row, id: "a".repeat(26), lastReplyAt: 4 };
    const refreshed =
      change === "moved cursor" ? { ...first, id: "b".repeat(26) } : first;
    const selected =
      change === "visible opener" ? { ...root, id: first.id } : root;
    const cursors: (string | undefined)[] = [];
    let abandoned: AbortSignal | undefined;
    const read: WorkspaceConnection["readFollowedThreads"] = async (
      query,
      signal,
    ) => {
      cursors.push(query.before);
      if (cursors.length === 2) {
        abandoned = signal;
        await new Promise<void>((resolve) =>
          signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
      }
      if (query.before) return { items: [row], nextBefore: null };
      const item = cursors.length === 1 ? first : refreshed;
      return { items: [item], nextBefore: item.id };
    };
    const account = {
      publishFollowedThreads,
      readFollowedThreads: read,
      readFollowedThreadTotals: async () => ({
        total: 2,
        totalUnreadThreads: 2,
        totalUnreadMentions: 0,
        totalUnreadUrgentMentions: 0,
      }),
      subscribeToChannelHistory: () => () => {},
    } as unknown as WorkspaceConnection;
    const sessionIssue = vi.fn();
    const { result } = renderHook(() =>
      useWorkspaceThreadInbox(account, team, true, true, sessionIssue),
    );
    await waitFor(() => expect(result.current.model).not.toBeNull());
    act(() => {
      result.current.resume(selected, {
        tab: "followed",
        id: selected.id,
        index: 1,
        restoreRowLimit: 3,
        position: { top: 90, id: root.id, offset: -3 },
      });
    });
    await waitFor(() => expect(cursors).toEqual([undefined, first.id]));
    expect(result.current.returnViewport).toBe("waiting");
    await act(async () => {
      await result.current.model?.refreshReadState();
    });
    await waitFor(() =>
      expect(cursors).toEqual([undefined, first.id, undefined, refreshed.id]),
    );
    expect(abandoned?.aborted).toBe(true);
    await waitFor(() => expect(result.current.returnViewport).toBe("ready"));
    expect(result.current.state?.page.rows?.map(({ id }) => id)).toEqual([
      refreshed.id,
      root.id,
    ]);
  },
);

const ignoreSessionIssue = () => {};
function ReturnScreen({
  account,
  opener,
  savedId,
  compact,
}: {
  account: WorkspaceConnection;
  opener: LocalPost;
  savedId: string;
  compact: boolean;
}) {
  const place = {
    tab: "followed" as const,
    id: savedId,
    index: 1,
    restoreRowLimit: 3,
    position: { id: root.id, top: 90, offset: 10 },
  };

  const inbox = useWorkspaceThreadInbox(
    account,
    team,
    true,
    true,
    ignoreSessionIssue,
  );
  if (!inbox.model || !inbox.state) return null;
  return (
    <>
      <button type="button" onClick={() => inbox.resume(opener, place)}>
        Back
      </button>
      <button type="button" onClick={inbox.closeThread}>
        Back to list
      </button>
      <button type="button" onClick={() => inbox.model?.refreshReadState()}>
        Receive read notice
      </button>
      <ThreadInboxPane
        model={inbox.model}
        state={inbox.state}
        selected={inbox.selectedId}
        compact={compact}
        visible={!compact || !inbox.selectedId}
        threadOpen={Boolean(inbox.selection)}
        place={inbox.returnPlace}
        finishListReturn={inbox.finishListReturn}
        didRestoreViewport={inbox.didRestoreViewport}
        returnViewport={inbox.returnViewport}
        choose={inbox.choose}
        locale="en"
        author={() => ({ name: "River" })}
        channel={() => "# Engineering"}
      />
    </>
  );
}

function renderReturnScreen(
  read: WorkspaceConnection["readFollowedThreads"],
  opener: LocalPost = root,
  savedId = opener.id,
  compact = false,
) {
  const account = {
    publishFollowedThreads,
    readFollowedThreads: read,
    readFollowedThreadTotals: async () => ({
      total: 2,
      totalUnreadThreads: 2,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    }),
    subscribeToChannelHistory: () => () => {},
  } as unknown as WorkspaceConnection;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  return render(
    <ReturnScreen
      account={account}
      opener={opener}
      savedId={savedId}
      compact={compact}
    />,
  );
}

test.each(["original row", "other row"])(
  "choosing the %s from a different returned thread captures the new scroll for Back",
  async (target) => {
    const otherPost = {
      ...root,
      id: "a".repeat(26),
      message: "Another discussion",
    };
    const other = { ...row, id: otherPost.id, post: otherPost };
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = vi
      .fn<WorkspaceConnection["readFollowedThreads"]>()
      .mockResolvedValueOnce({ items: [other], nextBefore: other.id })
      .mockImplementationOnce(async () => {
        await held;
        return { items: [row], nextBefore: null };
      });
    vi.mocked(inspectPostTarget).mockResolvedValueOnce({
      kind: "ready",
      teamId: team,
      channelId: otherPost.channelId,
      postId: other.id,
      rootId: null,
      post: otherPost,
    });
    const view = renderReturnScreen(
      read,
      root,
      target === "original row" ? other.id : root.id,
    );
    const bounds = measureReturnAnchor();
    try {
      fireEvent.click(await screen.findByRole("button", { name: "Back" }));
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      const list = screen.getByRole("tabpanel");
      list.scrollTop = 12;
      fireEvent.click(
        screen.getByRole("button", { name: /Another discussion/ }),
      );
      await act(async () => {
        release();
        await held;
      });
      expect(list.scrollTop).toBe(12);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
      });
      expect(list.scrollTop).toBe(12);
    } finally {
      release();
      bounds.mockRestore();
      view.unmount();
      vi.unstubAllGlobals();
    }
  },
);

function measureReturnAnchor() {
  return vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const list = this.closest<HTMLElement>('[role="tabpanel"]');
      return new DOMRect(
        0,
        this.dataset.inboxId === root.id ? 100 - (list?.scrollTop ?? 0) : 0,
        100,
        25,
      );
    });
}

test("retrying a temporary anchor-page failure completes the saved return position", async () => {
  const first = { ...row, id: "a".repeat(26), lastReplyAt: 4 };
  const neighbor = {
    ...row,
    id: "b".repeat(26),
    post: { ...root, id: "b".repeat(26), message: "Earlier neighbor" },
  };
  const read = vi
    .fn<WorkspaceConnection["readFollowedThreads"]>()
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    )
    .mockResolvedValueOnce({ items: [neighbor, row], nextBefore: null });
  const view = renderReturnScreen(read);
  const bounds = measureReturnAnchor();
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    const list = screen.getByRole("tabpanel");
    list.scrollTop = 12;
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(list.scrollTop).toBe(90));
    expect(document.activeElement).toBe(
      list.querySelector(`[data-inbox-id="${root.id}"]`),
    );
    expect(read.mock.calls.map(([q]) => q.before)).toEqual([
      undefined,
      first.id,
      first.id,
    ]);
  } finally {
    bounds.mockRestore();
    view.unmount();
    vi.unstubAllGlobals();
  }
});

test.each(["reveal list", "activate selected thread"])(
  "%s preserves a pending three-page return",
  async (action) => {
    const firstPost = {
      ...root,
      id: "a".repeat(26),
      message: "Visible opener",
    };
    const first = { ...row, id: firstPost.id, post: firstPost, lastReplyAt: 4 };
    const middle = { ...row, id: "b".repeat(26), lastReplyAt: 3 };
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = vi
      .fn<WorkspaceConnection["readFollowedThreads"]>()
      .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
      .mockImplementationOnce(async () => {
        await held;
        return { items: [middle], nextBefore: middle.id };
      })
      .mockResolvedValueOnce({ items: [row], nextBefore: null });
    const view = renderReturnScreen(
      read,
      action === "reveal list" ? root : firstPost,
    );
    const bounds = measureReturnAnchor();
    try {
      fireEvent.click(await screen.findByRole("button", { name: "Back" }));
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      const list = screen.getByRole("tabpanel");
      let top = 0;
      Object.defineProperty(list, "scrollTop", {
        get: () => top,
        set: (value: number) => {
          const limit = list.querySelector(`[data-inbox-id="${root.id}"]`)
            ? 200
            : 25;
          top = Math.min(value, limit);
        },
      });
      list.scrollTop = 12;
      if (action === "reveal list")
        fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
      else {
        const current = screen.getByRole("button", { name: /Visible opener/ });
        expect(current.getAttribute("aria-current")).toBe("true");
        fireEvent.click(current);
      }
      await act(async () => {
        release();
        await held;
      });
      await waitFor(() => expect(list.scrollTop).toBe(90));
      expect(read.mock.calls.map(([q]) => q.before)).toEqual([
        undefined,
        first.id,
        middle.id,
      ]);
    } finally {
      release();
      bounds.mockRestore();
      view.unmount();
      vi.unstubAllGlobals();
    }
  },
);

test("choosing Unread while Back reveals a pending Followed return keeps the new tab", async () => {
  const first = { ...row, id: "a".repeat(26), lastReplyAt: 4 };
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = vi.fn<WorkspaceConnection["readFollowedThreads"]>(
    async (query) => {
      if (query.unread) return { items: [row], nextBefore: null };
      if (!query.before) return { items: [first], nextBefore: first.id };
      await held;
      return { items: [row], nextBefore: null };
    },
  );
  const view = renderReturnScreen(read);
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
    const unread = screen.getByRole("tab", { name: /^Unread/ });
    fireEvent.click(unread);
    expect(unread.getAttribute("aria-selected")).toBe("true");
    await act(async () => {
      release();
      await held;
    });
    expect(unread.getAttribute("aria-selected")).toBe("true");
    expect(read.mock.calls.map(([q]) => q.unread)).toEqual([
      false,
      false,
      true,
    ]);
  } finally {
    release();
    view.unmount();
    vi.unstubAllGlobals();
  }
});

test.each([false, true])(
  "apply the return viewport once when the list is visible (compact: %s)",
  async (compact) => {
    const read = vi
      .fn<WorkspaceConnection["readFollowedThreads"]>()
      .mockResolvedValue({ items: [row], nextBefore: null });
    const view = renderReturnScreen(read, root, root.id, compact);
    const bounds = measureReturnAnchor();
    try {
      fireEvent.click(await screen.findByRole("button", { name: "Back" }));
      await screen.findByRole("button", { name: /Previously readable root/ });
      const list = screen.getByRole("tabpanel");
      if (compact) expect(list.scrollTop).toBe(0);
      else {
        await waitFor(() => expect(list.scrollTop).toBe(90));
        list.scrollTop = 120;
      }
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
      });
      expect(list.scrollTop).toBe(compact ? 90 : 120);
    } finally {
      bounds.mockRestore();
      view.unmount();
      vi.unstubAllGlobals();
    }
  },
);

test("revealing the compact list focuses its opener before the viewport anchor arrives", async () => {
  const post = { ...root, id: "a".repeat(26), message: "Visible opener" };
  const first = { ...row, id: post.id, post, lastReplyAt: 4 };
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = vi
    .fn<WorkspaceConnection["readFollowedThreads"]>()
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockImplementationOnce(async () => {
      await held;
      return { items: [row], nextBefore: null };
    });
  const view = renderReturnScreen(read, post, first.id, true);
  const bounds = measureReturnAnchor();
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /Visible opener/ }),
    );
    const tab = screen.getByRole("tab", { name: /^Followed/ });
    tab.focus();
    await act(async () => {
      release();
      await held;
    });
    await waitFor(() =>
      expect(screen.getByRole("tabpanel").scrollTop).toBe(90),
    );
    expect(document.activeElement).toBe(tab);
  } finally {
    release();
    bounds.mockRestore();
    view.unmount();
    vi.unstubAllGlobals();
  }
});

test("a compact list revealed during a failed personal read refresh restores its viewport after retry", async () => {
  const ready = { items: [row], nextBefore: null };
  const read = vi
    .fn<WorkspaceConnection["readFollowedThreads"]>()
    .mockResolvedValueOnce(ready)
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    )
    .mockResolvedValueOnce(ready);
  const view = renderReturnScreen(read, root, root.id, true);
  const bounds = measureReturnAnchor();
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    await screen.findByRole("button", { name: /Previously readable root/ });
    fireEvent.click(
      screen.getByRole("button", { name: "Receive read notice" }),
    );
    await screen.findByRole("button", { name: "Try again" });
    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
    const list = screen.getByRole("tabpanel");
    expect(list.scrollTop).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(list.scrollTop).toBe(90));
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    bounds.mockRestore();
    view.unmount();
    vi.unstubAllGlobals();
  }
});

test("Back seeks a hidden anchor again if a signed refresh pushes it onto the next page", async () => {
  const post = { ...root, id: "a".repeat(26), message: "Earlier opener" };
  const first = { ...row, id: post.id, post, lastReplyAt: 4 };
  const read = vi
    .fn<WorkspaceConnection["readFollowedThreads"]>()
    .mockResolvedValueOnce({ items: [first, row], nextBefore: null })
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockResolvedValueOnce({ items: [row], nextBefore: null });
  const view = renderReturnScreen(read, post, first.id, true);
  const bounds = measureReturnAnchor();
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    await screen.findByRole("button", { name: /Previously readable root/ });
    fireEvent.click(
      screen.getByRole("button", { name: "Receive read notice" }),
    );
    await waitFor(() =>
      expect(read.mock.calls.length).toBeGreaterThanOrEqual(2),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
    await waitFor(() =>
      expect(read.mock.calls.map(([q]) => q.before)).toEqual([
        undefined,
        undefined,
        first.id,
      ]),
    );
    expect(screen.getByRole("tabpanel").scrollTop).toBe(90);
  } finally {
    bounds.mockRestore();
    view.unmount();
    vi.unstubAllGlobals();
  }
});

test("an available viewport anchor restores immediately when the opener is absent", async () => {
  const absent = { ...root, id: "z".repeat(26), message: "Other thread" };
  const read = vi
    .fn<WorkspaceConnection["readFollowedThreads"]>()
    .mockResolvedValueOnce({ items: [row], nextBefore: row.id })
    .mockRejectedValue(new ResponseError(new Response(null, { status: 503 })));
  const view = renderReturnScreen(read, absent);
  const bounds = measureReturnAnchor();
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    const list = await screen.findByRole("tabpanel");
    await waitFor(() => expect(list.scrollTop).toBe(90));
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        list.querySelector(`[data-inbox-id="${root.id}"]`),
      ),
    );
    expect(list.scrollTop).toBe(90);
  } finally {
    bounds.mockRestore();
    view.unmount();
    vi.unstubAllGlobals();
  }
});

test("Back can focus an opener moved one row past the first page without moving its viewport", async () => {
  const post = { ...root, id: "z".repeat(26), message: "Original opener" };
  const opener = { ...row, id: post.id, post };
  const otherPost = { ...root, id: "b".repeat(26), message: "Replacement" };
  const replacement = { ...row, id: otherPost.id, post: otherPost };
  const read = vi
    .fn<WorkspaceConnection["readFollowedThreads"]>()
    .mockResolvedValueOnce({
      items: [row, replacement],
      nextBefore: replacement.id,
    })
    .mockResolvedValueOnce({ items: [opener], nextBefore: null });
  const view = renderReturnScreen(read, post);
  const bounds = measureReturnAnchor();
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    const list = await screen.findByRole("tabpanel");
    await waitFor(() => expect(list.scrollTop).toBe(90));
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
    const button = await screen.findByRole("button", {
      name: /Original opener/,
    });
    expect(document.activeElement).toBe(button);
    expect(list.scrollTop).toBe(90);
    expect(read.mock.calls.map(([q]) => q.before)).toEqual([
      undefined,
      replacement.id,
    ]);
  } finally {
    bounds.mockRestore();
    view.unmount();
    vi.unstubAllGlobals();
  }
});

test("a later channel thread choice owns the pane while an earlier local window is held", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reader = vi.fn(async ({ rootId }: { rootId: string }) => {
    if (rootId === root.id) await held;
    return {
      kind: "ready",
      root: { ...root, id: rootId },
      replies: [],
      up: { kind: "end" },
      down: { kind: "end" },
    };
  });
  const account = {
    readThreadWindow: reader,
    subscribeToChannelHistory: () => () => {},
  } as unknown as WorkspaceConnection;
  const { result } = renderHook(() =>
    useWorkspaceThreadInbox(account, team, true, false, ignoreSessionIssue),
  );
  const first = vi.fn(),
    second = vi.fn();
  const before = result.current.prepareChannelThread(root, first);
  const next = { ...root, id: "n".repeat(26) };
  await result.current.prepareChannelThread(next, second);
  release();
  await before;
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledExactlyOnceWith({
    result: {
      snapshot: expect.objectContaining({ kind: "ready", root: next }),
    },
  });
});

test("a reply removed during window preparation is absent when the channel thread opens", async () => {
  const history = createChannelHistoryChanges();
  const reply = {
    ...root,
    id: "p".repeat(26),
    rootId: root.id,
    cards: [
      {
        fields: [],
        linkPreview: {
          kind: "permalink" as const,
          channelId: root.channelId,
          postId: root.id,
          team: "",
          channelName: "",
          channelType: "D",
        },
      },
    ],
  };
  const page = {
    kind: "ready",
    root,
    up: { kind: "end" },
    down: { kind: "end" },
  } as const;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reader = vi
    .fn<WorkspaceConnection["readThreadWindow"]>()
    .mockImplementationOnce(async () => {
      await held;
      return { ...page, replies: [reply] };
    })
    .mockResolvedValue({ ...page, replies: [] });
  const account = {
    readThreadWindow: reader,
    prepareOpeningPosts: vi.fn(async (rows) => rows),
    subscribeToChannelHistory: history.subscribe,
  } as unknown as WorkspaceConnection;
  const { result } = renderHook(() =>
    useWorkspaceThreadInbox(account, team, true, false, ignoreSessionIssue),
  );
  const show = vi.fn();
  const opening = result.current.prepareChannelThread(root, show);
  history.notify(root.channelId, undefined, [
    { kind: "remove", id: reply.id, channelId: root.channelId },
  ]);
  release();
  await opening;
  expect(reader).toHaveBeenCalledTimes(2);
  expect(account.prepareOpeningPosts).not.toHaveBeenCalled();
  expect(show).toHaveBeenCalledExactlyOnceWith({
    result: { snapshot: { ...page, replies: [] } },
  });
  history.close();
});
