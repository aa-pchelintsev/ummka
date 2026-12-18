import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState, useSyncExternalStore } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type FollowedPageRead,
  publishFollowedThreads,
} from "../mattermost/account-followed-threads.ts";
import { DisplayPreferences } from "./display-preferences.ts";
import { ThreadInboxPane } from "./ThreadInboxPane.tsx";
import type { ThreadInboxPlace } from "./thread-inbox.ts";
import { openThreadInbox } from "./thread-inbox.ts";
import type {
  ThreadInboxModel,
  ThreadInboxRow,
} from "./use-workspace-thread-inbox.ts";

const room = "c".repeat(26),
  team = "t".repeat(26),
  user = "u".repeat(26);
function item(key: string, message: string): ThreadInboxRow {
  const id = key.repeat(26);
  return {
    id,
    lastReplyAt: 30,
    lastViewedAt: 0,
    unreadReplies: 0,
    unreadMentions: 0,
    isUrgent: false,
    replyCount: 2,
    participantIds: [],
    post: {
      id,
      userId: user,
      channelId: room,
      rootId: null,
      message,
      messageSource: null,
      type: "",
      hashtags: "",
      isPinned: false,
      createAt: 1,
      updateAt: 1,
      editAt: 0,
    },
  };
}
function Harness({
  model,
  visible,
  place,
  restoring,
}: {
  visible?: boolean;
  restoring?: boolean;
  model: ThreadInboxModel;
  place?: ThreadInboxPlace;
}) {
  const state = useSyncExternalStore(model.subscribe, model.getSnapshot);
  const [applied, didRestoreViewport] = useState<ThreadInboxPlace>();
  return (
    <ThreadInboxPane
      model={model}
      visible={visible}
      selected={place?.id}
      finishListReturn={() => {}}
      returnViewport={
        place && applied === place
          ? "applied"
          : state.page.status === "ready" && !restoring
            ? "ready"
            : "waiting"
      }
      didRestoreViewport={didRestoreViewport}
      place={place}
      state={state}
      locale="en"
      author={() => ({ name: "River" })}
      channel={() => "# Engineering"}
      choose={() => {}}
    />
  );
}
let atEdge: () => void;
beforeEach(() =>
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        atEdge = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  ),
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function setup(place?: ThreadInboxPlace, restoring = false, timeZone?: string) {
  const read = vi.fn<FollowedPageRead>();
  const model = openThreadInbox(
    {
      publishFollowedThreads: publishFollowedThreads.bind({
        readFollowedThreads: read,
      }),
      readFollowedThreadTotals: async () => ({
        total: 11,
        totalUnreadThreads: 2,
        totalUnreadMentions: 0,
        totalUnreadUrgentMentions: 0,
      }),
    },
    team,
  );
  const view = render(
    <Harness model={model} place={place} restoring={restoring} />,
    {
      wrapper: timeZone
        ? ({ children }) => (
            <DisplayPreferences
              value={{
                useMilitaryTime: true,
                oneClickReactionsEnabled: false,
                timeZone,
              }}
            >
              {children}
            </DisplayPreferences>
          )
        : undefined,
    },
  );
  return {
    model,
    read,
    setVisible: (visible: boolean) =>
      view.rerender(<Harness model={model} visible={visible} />),
    finishedReturn: () =>
      view.rerender(<Harness model={model} place={place} />),
  };
}

test("a reply on today's account date shows its clock across device midnight", async () => {
  const now = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.UTC(2026, 6, 2, 0, 30));
  try {
    const { model, read } = setup(undefined, false, "Europe/Moscow");
    const row = {
      ...item("a", "Yesterday on the device"),
      lastReplyAt: Date.UTC(2026, 6, 1, 22, 30),
    };
    read.mockResolvedValue({ items: [row], nextBefore: null });
    await act(() => model.show("followed"));
    const discussion = await screen.findByRole("button", {
      name: /Yesterday on the device/,
    });
    expect(discussion.querySelector("time")?.textContent).toBe("01:30");
  } finally {
    now.mockRestore();
  }
});

test("the first list read shows one loading message while totals also wait", () => {
  const model = openThreadInbox(
    {
      publishFollowedThreads: () => new Promise(() => {}),
      readFollowedThreadTotals: () => new Promise(() => {}),
    },
    team,
  );
  render(<Harness model={model} />);
  act(() => {
    void model.show("followed");
  });
  expect(
    screen.getAllByRole("status").map((status) => status.textContent),
  ).toEqual(["Loading messages…"]);
  act(() => model.close());
});

test("keeps all Markdown heading levels bold in thread previews", async () => {
  const { model, read } = setup();
  const headings = [
    "# Release [guide](https://example.test/guide)",
    "## Review *notes*",
    "### Check `logs`",
    "#### Schedule",
    "##### Samples",
    "###### Follow-up",
    "Setext heading\n--------------",
  ];
  const row = {
    ...item(
      "a",
      ["Opening paragraph.", ...headings, "Closing paragraph."].join("\n\n"),
    ),
    unreadReplies: 2,
  };
  read.mockResolvedValue({ items: [row], nextBefore: null });
  await act(() => model.show("followed"));
  for (const tab of [/^Followed threads/u, /^Unread/u]) {
    fireEvent.click(screen.getByRole("tab", { name: tab }));
    await screen.findByRole("tab", { name: tab, selected: true });
    const entry = await screen.findByRole("button", {
      name: /Opening paragraph\. Release guide/,
    });
    const preview = entry.querySelector(".inbox-excerpt");
    expect(preview?.textContent).toBe(
      "Opening paragraph. Release guide Review notes Check logs Schedule Samples Follow-up Setext heading Closing paragraph.",
    );
    const bold = [...(preview?.querySelectorAll("strong") ?? [])].map(
      (node) => node.textContent,
    );
    expect(bold).toEqual([
      "Release",
      "guide",
      "Review",
      "notes",
      "Check",
      "logs",
      "Schedule",
      "Samples",
      "Follow-up",
      "Setext heading",
    ]);
    expect(preview?.querySelector("strong > em")?.textContent).toBe("notes");
    expect(preview?.querySelector("strong > code")?.textContent).toBe("logs");
    expect(entry.querySelector("a, h1, h2, h3, h4, h5, h6")).toBeNull();
  }
  act(() => model.close());
});

test("keeps accepted entries when the edge fails and gives the first new discussion focus after keyboard retry", async () => {
  const { model, read } = setup(),
    a = item("a", "First"),
    hidden = { ...item("b", "Private body"), post: null },
    c = item("c", "Next **visible** discussion");
  read
    .mockResolvedValueOnce({ items: [a, hidden], nextBefore: hidden.id })
    .mockRejectedValueOnce(Error("network"))
    .mockResolvedValueOnce({ items: [c], nextBefore: null });
  await act(() => model.show("followed"));
  const first = screen.getByRole("button", { name: /First/ });
  expect(screen.queryByText("Private body")).toBeNull();
  await act(async () => {
    atEdge();
    atEdge();
  });
  expect(screen.getByRole("alert").textContent).toContain(
    "Couldn’t load earlier discussions",
  );
  expect(first.isConnected).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  const last = await screen.findByRole("button", {
    name: /Next visible discussion/,
  });
  await waitFor(() => expect(document.activeElement).toBe(last));
  expect(read.mock.calls.map(([q]) => q.before)).toEqual([
    undefined,
    hidden.id,
    hidden.id,
  ]);
  expect(
    screen.getByText("Earlier discussions loaded. End of the list."),
  ).toBeTruthy();
});
test.each(["followed", "unread"] as const)(
  "keyboard pagination keeps its original boundary when a remote read changes %s",
  async (tab) => {
    const { model, read } = setup();
    const first = { ...item("a", "First"), lastReplyAt: 50 };
    const last = { ...item("d", "Last visible"), lastReplyAt: 40 };
    const older = { ...item("b", "First older discussion"), lastReplyAt: 35 };
    const second = { ...item("c", "Second older discussion"), lastReplyAt: 30 };
    const recent = { ...item("n", "Newer discussion"), lastReplyAt: 60 };
    const sameTime = {
      ...item("e", "Same time as the old cursor"),
      lastReplyAt: 40,
    };
    const shifted = tab === "unread" ? [sameTime, older] : [recent, first];
    const cursor = shifted[1].id;
    let finish!: (value: Awaited<ReturnType<FollowedPageRead>>) => void;
    const held = new Promise<Awaited<ReturnType<FollowedPageRead>>>(
      (resolve) => {
        finish = resolve;
      },
    );
    read
      .mockResolvedValueOnce({ items: [first, last], nextBefore: last.id })
      .mockReturnValueOnce(held)
      .mockResolvedValueOnce({ items: shifted, nextBefore: cursor })
      .mockResolvedValueOnce({
        items: tab === "unread" ? [second] : [last, older],
        nextBefore: null,
      });
    await act(() => model.show(tab));
    const button = screen.getByRole("button", {
      name: "Show earlier discussions",
    });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(
      screen
        .getByText("Loading discussions…")
        .closest(".page-edge--list[data-loading]"),
    ).toBeTruthy();
    try {
      await act(() => model.refreshReadState());
      expect(read.mock.calls.map(([query]) => query.before)).toEqual([
        undefined,
        last.id,
        undefined,
        cursor,
      ]);
      const row = screen.getByRole("button", {
        name: /First older discussion/,
      });
      await waitFor(() => expect(document.activeElement).toBe(row));
    } finally {
      await act(async () => finish({ items: [], nextBefore: null }));
    }
  },
);

test("keyboard pagination passes newer pages until an older available discussion appears", async () => {
  const { model, read } = setup();
  const first = { ...item("a", "Original boundary"), lastReplyAt: 40 };
  const newer = { ...item("n", "New discussion"), lastReplyAt: 50 };
  const hidden = { ...item("h", "Hidden"), lastReplyAt: 35, post: null };
  const older = { ...item("o", "Older discussion"), lastReplyAt: 30 };
  let release!: () => void;
  read
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockImplementationOnce(async () => {
      await new Promise<void>((done) => {
        release = done;
      });
      return { items: [older], nextBefore: null };
    })
    .mockResolvedValueOnce({ items: [newer], nextBefore: newer.id })
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockResolvedValueOnce({ items: [hidden], nextBefore: hidden.id })
    .mockResolvedValueOnce({ items: [older], nextBefore: null });
  await act(() => model.show("unread"));
  const button = screen.getByRole("button", {
    name: "Show earlier discussions",
  });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  try {
    await act(() => model.refreshReadState());
    const row = screen.getByRole("button", { name: /Older discussion/ });
    await waitFor(() => expect(document.activeElement).toBe(row));
  } finally {
    await act(async () => release());
  }
});

test("keyboard pagination retains the focus transfer when the refreshing socket retires", async () => {
  const { model, read } = setup();
  const first = { ...item("a", "First"), lastReplyAt: 40 };
  const earlier = { ...item("e", "Earlier discussion"), lastReplyAt: 30 };
  let release!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const heldPage = async () => {
    await held;
    return { items: [first], nextBefore: null };
  };
  read
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockImplementationOnce(heldPage)
    .mockImplementationOnce(heldPage)
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockResolvedValueOnce({ items: [earlier], nextBefore: null });
  await act(() => model.show("followed"));
  const button = screen.getByRole("button", {
    name: "Show earlier discussions",
  });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  const delivery = new AbortController();
  try {
    await act(async () => {
      void model.refreshReadState(delivery.signal);
    });
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => delivery.abort());
    await act(() => model.refreshReadState());
    const row = screen.getByRole("button", { name: /Earlier discussion/ });
    await waitFor(() => expect(document.activeElement).toBe(row));
  } finally {
    await act(async () => release());
  }
});

test.each(["read", "unfollow", "follow"] as const)(
  "a local %s confirmation resumes the requested earlier page and its keyboard focus",
  async (action) => {
    const { model, read } = setup();
    const first = { ...item("a", "First"), lastReplyAt: 40 };
    const denied = { ...item("r", "Unavailable discussion"), lastReplyAt: 45 };
    const newer = { ...item("n", "Newer"), lastReplyAt: 50 };
    const earlier = { ...item("e", "Earlier discussion"), lastReplyAt: 30 };
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    read
      .mockResolvedValueOnce({ items: [denied, first], nextBefore: first.id })
      .mockImplementationOnce(async () => {
        await held;
        return { items: [], nextBefore: null };
      })
      .mockResolvedValueOnce({ items: [newer, denied], nextBefore: denied.id })
      .mockResolvedValueOnce({ items: [earlier], nextBefore: null });
    await act(() => model.show("followed"));
    act(() => model.revokeRoot(denied.id));
    const button = screen.getByRole("button", {
      name: "Show earlier discussions",
    });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    try {
      await act(() => {
        if (action === "follow") return model.confirmFollow();
        if (action === "unfollow") return model.confirmUnfollow(first.id);
        return model.confirmRead({ ...first, lastViewedAt: 50 });
      });
      const row = screen.getByRole("button", { name: /Earlier discussion/ });
      await waitFor(() => expect(document.activeElement).toBe(row));
      expect(
        screen.queryByRole("button", { name: /Unavailable discussion/ }),
      ).toBeNull();
    } finally {
      await act(async () => release());
    }
  },
);

test.each(["follow", "read during pagination"] as const)(
  "a keyboard retry repeats the failed first page after %s",
  async (action) => {
    const { model, read } = setup();
    const first = { ...item("a", "Original"), lastReplyAt: 40 };
    const newer = { ...item("n", "Newly followed"), lastReplyAt: 50 };
    const earlier = { ...item("e", "Earlier discussion"), lastReplyAt: 30 };
    read.mockResolvedValueOnce({ items: [first], nextBefore: first.id });
    await act(() => model.show("followed"));
    let release: (() => void) | undefined;
    if (action !== "follow") {
      read.mockImplementationOnce(async () => {
        await new Promise<void>((done) => {
          release = done;
        });
        return { items: [], nextBefore: null };
      });
      const edge = screen.getByRole("button", {
        name: "Show earlier discussions",
      });
      edge.focus();
      fireEvent.click(edge);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    }
    read
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce({ items: [newer, first], nextBefore: first.id })
      .mockResolvedValueOnce({ items: [earlier], nextBefore: null });
    try {
      await act(() =>
        action === "follow"
          ? model.confirmFollow()
          : model.confirmRead({ ...first, lastViewedAt: 50 }),
      );
      const retry = screen.getByRole("button", { name: "Try again" });
      retry.focus();
      fireEvent.click(retry);
      await screen.findByRole("button", { name: /Newly followed/ });
      const requests = read.mock.calls.map(([q]) => q.before);
      expect(requests.slice(action === "follow" ? 1 : 2)).toEqual(
        action === "follow"
          ? [undefined, undefined]
          : [undefined, undefined, first.id],
      );
      if (action !== "follow")
        await waitFor(() =>
          expect(document.activeElement).toBe(
            screen.getByRole("button", { name: /Earlier discussion/ }),
          ),
        );
    } finally {
      await act(async () => release?.());
    }
  },
);

test.each(["retry", "another row", "tab"] as const)(
  "a remote refresh replacing the pagination retry respects focus on %s",
  async (destination) => {
    const { model, read } = setup();
    const first = { ...item("a", "Original discussion"), lastReplyAt: 40 };
    const earlier = { ...item("e", "Earlier discussion"), lastReplyAt: 30 };
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    read
      .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
      .mockRejectedValueOnce(Error("offline"))
      .mockImplementationOnce(async () => {
        await held;
        return { items: [first], nextBefore: first.id };
      })
      .mockResolvedValueOnce({ items: [earlier], nextBefore: null });
    await act(() => model.show("followed"));
    const button = screen.getByRole("button", {
      name: "Show earlier discussions",
    });
    button.focus();
    fireEvent.click(button);
    const retry = await screen.findByRole("button", { name: "Try again" });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    let refreshed!: Promise<void>;
    await act(async () => {
      refreshed = model.refreshReadState();
    });
    const selected =
      destination === "another row"
        ? screen.getByRole("button", { name: /Original discussion/ })
        : screen.getByRole("tab", { name: "Followed threads" });
    if (destination !== "retry") selected.focus();
    await act(async () => {
      release();
      await refreshed;
    });
    const older = screen.getByRole("button", { name: /Earlier discussion/ });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        destination === "retry" ? older : selected,
      ),
    );
  },
);

test.each(["more", "end", "empty", "another control"] as const)(
  "a passive page refresh preserves the unactivated pagination control: %s",
  async (outcome) => {
    const { model, read } = setup();
    const row = item("a", "Current discussion");
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    read
      .mockResolvedValueOnce({ items: [row], nextBefore: row.id })
      .mockImplementationOnce(async () => {
        await held;
        return {
          items: outcome === "empty" ? [] : [row],
          nextBefore: outcome === "more" ? row.id : null,
        };
      });
    await act(() => model.show("followed"));
    const more = () =>
      screen.getByRole("button", { name: "Show earlier discussions" });
    more().focus();
    let refresh!: Promise<void>;
    await act(async () => {
      refresh = model.refreshReadState(new AbortController().signal);
    });
    const panel = screen.getByRole("tabpanel");
    expect(document.activeElement).toBe(panel);
    const tab = screen.getByRole("tab", { selected: true });
    if (outcome === "another control") tab.focus();
    await act(async () => {
      release();
      await refresh;
    });
    const target =
      outcome === "another control"
        ? tab
        : outcome === "more"
          ? more()
          : outcome === "empty"
            ? panel
            : screen.getByRole("button", { name: /Current discussion/ });
    expect(document.activeElement).toBe(target);
    expect(read).toHaveBeenCalledTimes(2);
  },
);

test.each([
  ["counts", false],
  ["counts", true],
  ["page", false],
  ["page", true],
] as const)(
  "a passive refresh restores the %s retry focus unless the user moves it (moved: %s)",
  async (kind, move) => {
    const row = item("a", "Recovered discussion");
    const page = { items: [row], nextBefore: null };
    const counts = {
      total: 1,
      totalUnreadThreads: 0,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    };
    const read = vi.fn<FollowedPageRead>().mockResolvedValue(page);
    const totals = vi.fn(async () => counts);
    const model = openThreadInbox(
      {
        publishFollowedThreads: publishFollowedThreads.bind({
          readFollowedThreads: read,
        }),
        readFollowedThreadTotals: totals,
      },
      team,
    );
    render(<Harness model={model} />);
    const request = kind === "counts" ? totals : read;
    request.mockRejectedValueOnce(Error("offline"));
    await act(() => model.show("followed"));
    const retry = screen.getByRole("button", {
      name: kind === "counts" ? "Retry loading counts" : "Try again",
    });
    retry.focus();
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    if (kind === "counts")
      totals.mockImplementationOnce(async () => {
        await held;
        return counts;
      });
    else
      read.mockImplementationOnce(async () => {
        await held;
        return page;
      });
    let refresh!: Promise<void>;
    await act(async () => {
      refresh = model.refreshReadState(new AbortController().signal);
    });
    expect(document.activeElement).toBe(
      kind === "counts" ? retry : screen.getByRole("tabpanel"),
    );
    const other = screen.getByRole("tab", { name: "Unread" });
    if (move) other.focus();
    await act(async () => {
      release();
      await refresh;
    });
    const expected = move
      ? other
      : kind === "counts"
        ? screen.getByRole("tab", { selected: true })
        : screen.getByRole("button", { name: /Recovered discussion/ });
    expect(document.activeElement).toBe(expected);
    act(() => model.close());
  },
);

test("a page of inaccessible roots keeps the server boundary and a visible attachment-only root can be opened", async () => {
  const { model, read } = setup(),
    hidden = { ...item("b", "Private body"), post: null },
    empty = item("e", "");
  read
    .mockResolvedValueOnce({ items: [hidden], nextBefore: hidden.id })
    .mockResolvedValueOnce({ items: [empty], nextBefore: null });
  await act(() => model.show("followed"));
  expect(
    screen.getByText("No available discussions on this page."),
  ).toBeTruthy();
  expect(screen.queryByText("No followed threads yet.")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Show earlier discussions" }),
  );
  expect(await screen.findByRole("button", { name: /Message/ })).toBeTruthy();
});
test("keeps delayed pages with their own tabs and restores the loaded tab without issuing another request", async () => {
  const { model, read } = setup();
  let first!: (p: Awaited<ReturnType<FollowedPageRead>>) => void;
  read
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          first = resolve;
        }),
    )
    .mockResolvedValueOnce({
      items: [item("c", "Unread only")],
      nextBefore: null,
    });
  act(() => {
    void model.show("followed");
  });
  const followed = screen.getByRole("tab", { name: "Followed threads" });
  followed.focus();
  fireEvent.keyDown(followed, { key: "ArrowRight" });
  const unread = await screen.findByRole("button", { name: /Unread only/ });
  await act(async () =>
    first({ items: [item("a", "Followed only")], nextBefore: null }),
  );
  expect(unread.isConnected).toBe(true);
  expect(screen.queryByText("Followed only")).toBeNull();
  fireEvent.click(followed);
  expect(
    await screen.findByRole("button", { name: /Followed only/ }),
  ).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
});

test.each(["neighbor", "empty", "external focus"] as const)(
  "maintains keyboard focus when revalidation removes a row: %s",
  async (outcome) => {
    const { model, read } = setup();
    const rows = [
      item("a", "Previous discussion"),
      item("b", "Removed discussion"),
      item("c", "Next discussion"),
    ];
    let settle!: (page: Awaited<ReturnType<FollowedPageRead>>) => void;
    read
      .mockResolvedValueOnce({ items: rows, nextBefore: null })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settle = resolve;
          }),
      );
    await act(() => model.show("followed"));
    const list = screen.getByRole("tabpanel");
    vi.spyOn(list, "getClientRects").mockReturnValue({
      length: 1,
    } as DOMRectList);
    let refresh!: Promise<void>;
    await act(async () => {
      model.hide();
      refresh = model.show("followed");
      await Promise.resolve();
    });
    const removed = screen.getByRole("button", { name: /Removed discussion/ });
    removed.focus();
    expect(document.activeElement).toBe(removed);
    const tab = screen.getByRole("tab", { name: "Followed threads" });
    if (outcome === "external focus") tab.focus();
    await act(async () => {
      settle({
        items: outcome === "empty" ? [] : [rows[2], rows[0]],
        nextBefore: null,
      });
      await refresh;
    });
    expect(removed.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      outcome === "neighbor"
        ? screen.getByRole("button", { name: /Next discussion/ })
        : tab,
    );
  },
);

test("the row keeps one status marker even when discussion actions are unavailable", async () => {
  const { model, read } = setup();
  read.mockResolvedValueOnce({
    items: [
      {
        ...item("a", "Last exact value"),
        unreadReplies: 99,
        unreadMentions: 99,
      },
      {
        ...item("b", "Above the limit"),
        unreadReplies: 126,
        unreadMentions: 125,
      },
      { ...item("c", "Unread without mentions"), unreadReplies: 1 },
      item("d", "Already read"),
    ],
    nextBefore: null,
  });
  await act(() => model.show("followed"));
  for (const [message, count, printed] of [
    ["Last exact value", 99, "99"],
    ["Above the limit", 125, "99+"],
  ] as const) {
    const row = screen.getByRole("button", { name: new RegExp(message) });
    const marker = within(row).getByRole("img", { name: `Mentions: ${count}` });
    expect(marker.textContent).toBe(printed);
    expect(marker.parentElement?.parentElement).toBe(row);
    expect(row.querySelector(".inbox-unread-dot")).toBeNull();
  }
  const unread = screen.getByRole("button", {
    name: /Unread without mentions/,
  });
  expect(
    unread.querySelector(".inbox-row-indicator > .inbox-unread-dot"),
  ).not.toBeNull();
  expect(unread.getAttribute("aria-description")).toBe("Unread");
  expect(unread.querySelector(".inbox-mention-count")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Discussion actions" }),
  ).toBeNull();
  expect(
    screen
      .getByRole("button", { name: /Already read/ })
      .querySelector(".inbox-row-indicator"),
  ).toBeNull();
});

for (const tab of ["followed", "unread"] as const) {
  for (const change of ["insert", "promote"] as const) {
    test.each([
      [0, true],
      [1, true],
      [60, true],
      [0, false],
      [1, false],
      [60, false],
    ] as const)(
      `keeps the top or visible row on ${tab} after ${change} at %i (visible: %s)`,
      async (top, visible) => {
        const { model, read, setVisible } = setup();
        const rows = ["a", "b", "c"].map((key, index) => ({
          ...item(key, "Discussion " + key),
          lastReplyAt: 30 - index,
          unreadReplies: 1,
        }));
        read.mockResolvedValueOnce({ items: rows, nextBefore: null });
        await act(() => model.show(tab));
        const list = screen.getByRole("tabpanel");
        vi.spyOn(list, "getClientRects").mockReturnValue({
          length: 1,
        } as DOMRectList);
        const buttons = () =>
          Array.from(list.querySelectorAll<HTMLElement>("[data-inbox-id]"));
        for (const row of buttons()) {
          vi.spyOn(row, "getBoundingClientRect").mockImplementation(
            () =>
              new DOMRect(
                0,
                buttons().indexOf(row) * 50 - list.scrollTop,
                160,
                50,
              ),
          );
        }
        list.scrollTop = top;
        const focused = buttons()[1];
        focused.focus();
        if (!visible) setVisible(false);
        const first = {
          ...(change === "insert" ? item("d", "Discussion d") : rows[2]),
          lastReplyAt: 40,
          unreadReplies: 1,
        };
        read.mockResolvedValueOnce({
          items: [first, ...rows.filter((row) => row.id !== first.id)],
          nextBefore: null,
        });
        await act(() => model.refreshReadState());
        if (!visible) setVisible(true);
        expect(buttons()[0]?.dataset.inboxId).toBe(first.id);
        expect(list.scrollTop).toBe(top <= 1 ? 0 : top + 50);
        expect(document.activeElement).toBe(focused);
        act(() => model.close());
      },
    );
  }
}

test("a signed read refresh preserves the reader's new position after returning to a saved link", async () => {
  const thread = item("r", "Returned discussion");
  const place: ThreadInboxPlace = {
    tab: "followed",
    id: thread.id,
    index: 0,
    restoreRowLimit: 1,
    position: { top: 10, offset: 0 },
  };
  const { model, read } = setup(place);
  read.mockResolvedValue({ items: [thread], nextBefore: null });
  await act(async () => model.show("followed"));
  const list = screen.getByRole("tabpanel");
  expect(list.scrollTop).toBe(10);
  list.scrollTop = 90;
  await act(async () => model.refreshReadState());
  expect(list.scrollTop).toBe(90);
  act(() => model.close());
});

test("return navigation applies the saved position after fetching its anchor page", async () => {
  const first = item("a", "First page"),
    anchor = item("b", "Returned discussion");
  const place: ThreadInboxPlace = {
    tab: "followed",
    id: anchor.id,
    index: 1,
    restoreRowLimit: 2,
    position: { id: anchor.id, top: 90, offset: 10 },
  };
  const { model, read, finishedReturn } = setup(place, true);
  read
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockResolvedValueOnce({ items: [anchor], nextBefore: null });
  const list = screen.getByRole("tabpanel");
  let top = 0,
    limit = 25;
  Object.defineProperty(list, "scrollTop", {
    get: () => top,
    set: (n: number) => {
      top = Math.min(n, limit);
    },
  });
  await act(() => model.show("followed"));
  limit = 200;
  await act(() => model.loadMore());
  const row = list.querySelector<HTMLElement>(`[data-inbox-id="${anchor.id}"]`);
  if (!row) throw new Error("Missing return anchor");
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 100 - top, 100, 20),
  );
  finishedReturn();
  expect(top).toBe(90);
  act(() => model.close());
});
