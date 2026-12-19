import {
  findChannelShortcut,
  resizeWorkspace,
} from "./navigation.test-utils.ts";

// Install the native mocks before importing the application.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import { isAndroid } from "../build-platform.ts";
import { observeTextTooltips } from "../controls/text-tooltip.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import {
  fixture,
  other,
  reply,
  root,
  summer,
  winter,
} from "./navigation-app.test-utils.tsx";
import {
  observePageMarkers,
  workspaceCommandModifier,
} from "./workspace-dom.test-utils.ts";
import { inboxItem } from "./workspace-thread.test-utils.ts";

test("received reactions show all badges, open a reply and restore the row and toolbar", async () => {
  resizeWorkspace(1440);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, profileReads } = fixture();
  const vera = channelProfile({ id: other, username: "vera" });
  profileReads.mockResolvedValue([vera]);
  account.readSavedProfiles.mockResolvedValue({
    profiles: { [other]: vera },
    usernames: { vera: other },
  });
  account.readReactionActivity.mockResolvedValue({
    membership: "0",
    seenThrough: 50,
    compactTab: "mentions",
    hasNew: true,
  });
  const reactions = Array.from({ length: 20 }, (_, i) => ({
    postId: reply.id,
    channelId: reply.channelId,
    userId: other,
    emojiName: i === 0 ? "heart" : "party" + i,
    createAt: 100,
    updateAt: 100,
    deleteAt: 0,
    remoteId: "",
  }));
  account.readReceivedReactions.mockResolvedValue({
    membership: "0",
    items: [
      {
        at: 100,
        post: { ...reply, message: "## Release **ready**", reactions },
      },
    ],
    next: null,
  });
  const trigger = await screen.findByRole("button", {
    name: /^Reactions to my messages, New/,
  });
  fireEvent.click(trigger);
  const row = await screen.findByRole("button", { name: /Release ready/ });
  expect(row.querySelectorAll(".post-reaction")).toHaveLength(20);
  expect(row.querySelector("button")).toBeNull();
  await waitFor(() =>
    expect(
      row
        .querySelector('[data-reaction-name="heart"]')
        ?.getAttribute("data-tooltip"),
    ).toBe("vera"),
  );
  expect(row.querySelector(".inbox-excerpt")?.textContent).toBe(
    "Release ready",
  );
  expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
  const list = row.closest(".collection-rows") as HTMLElement;
  list.scrollTop = 19;
  fireEvent.click(row.querySelector(".post-reaction") as HTMLElement);
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(thread).findByText(reply.message)).toBeTruthy();
  expect(account.markReactionActivitySeen).toHaveBeenCalledWith(
    winter,
    100,
    "0",
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to reactions" }));
  const restored = await screen.findByRole("button", { name: /Release ready/ });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(restored.getAttribute("aria-current")).toBe("true");
  expect(restored.closest(".collection-rows")?.scrollTop).toBe(19);
  fireEvent.keyDown(restored, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test.each([0, 1, 39])(
  "reopening reactions follows the head only at the start (scroll %i)",
  async (scroll) => {
    resizeWorkspace(1440);
    const { account } = fixture();
    const first = { post: { ...root, message: "Earlier reaction" }, at: 90 };
    const next = { post: { ...reply, message: "Newest reaction" }, at: 100 };
    const page = { membership: "0", next: null };
    account.readReceivedReactions.mockResolvedValue({
      ...page,
      items: [first],
    });
    const opener = await screen.findByRole("button", {
      name: "Reactions to my messages",
    });
    const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    onTestFinished(() => geometry.mockRestore());
    geometry.mockImplementation(function (this: HTMLElement) {
      const pane = this.closest<HTMLElement>(".collection-rows");
      if (!pane || !this.hasAttribute("data-collection-post"))
        return new DOMRect(0, 0, 300, 180);
      const rows = [...pane.querySelectorAll("[data-collection-post]")];
      return new DOMRect(0, rows.indexOf(this) * 90 - pane.scrollTop, 300, 90);
    });
    fireEvent.click(opener);
    const row = await screen.findByRole("button", { name: /Earlier reaction/ });
    const pane = row.closest<HTMLElement>(".collection-rows");
    if (!pane) throw new Error("Missing reaction list");
    pane.scrollTop = scroll;
    fireEvent.click(opener);
    account.readReceivedReactions.mockResolvedValue({
      ...page,
      items: [next, first],
    });
    fireEvent.click(opener);
    const newest = await screen.findByRole("button", {
      name: /Newest reaction/,
    });
    expect(newest.closest(".collection-rows")?.scrollTop).toBe(
      scroll <= 1 ? 0 : 90 + scroll,
    );
  },
);

test.each(["list", "post"])(
  "stepping to the next result cancels a Reactions revisit when the %s finishes first",
  async (first) => {
    resizeWorkspace(1440);
    const { account } = fixture();
    const page = {
      membership: "0",
      items: [
        { post: { ...root, message: "First result" }, at: 120 },
        { post: reply, at: 100 },
      ],
      next: null,
    };
    account.readReceivedReactions.mockResolvedValue(page);
    const entry = await screen.findByRole("button", {
      name: "Reactions to my messages",
    });
    fireEvent.click(entry);
    fireEvent.click(
      await screen.findByRole("button", { name: /First result/ }),
    );
    const back = await screen.findByRole("button", {
      name: "Back to reactions",
    });
    let finishList!: () => void;
    let finishPost!: () => void;
    account.refreshReceivedReactions.mockClear();
    account.readReceivedReactions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishList = () => resolve(page);
        }),
    );
    const read = account.readPostAnchor.getMockImplementation();
    if (!read) throw Error("Missing post fixture");
    account.readPostAnchor.mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        finishPost = resolve;
      });
      return read(...args);
    });
    fireEvent.click(entry);
    fireEvent.keyDown(window, {
      key: "g",
      code: "KeyG",
      ...workspaceCommandModifier(),
    });
    await waitFor(() =>
      expect(account.readPostAnchor.mock.calls.at(-1)?.[0]).toBe(reply.id),
    );
    if (first === "list") await act(async () => finishList());
    expect(back.isConnected).toBe(true);
    await act(async () => finishPost());
    await screen.findByText("2 of 2");
    if (first === "post") await act(async () => finishList());
    expect(screen.getByText("2 of 2")).toBeTruthy();
    expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
  },
);

test("canceling a pending Reactions revisit preserves the result return route and row", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const page = {
    membership: "0",
    items: [{ post: { ...reply, message: "Retained result" }, at: 100 }],
    next: null,
  };
  account.readReceivedReactions.mockResolvedValue(page);
  const open = () =>
    screen.getByRole("button", { name: "Reactions to my messages" });
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const row = () => screen.findByRole("button", { name: /Retained result/ });
  fireEvent.click(await row());
  const back = await screen.findByRole("button", { name: "Back to reactions" });
  let finish!: () => void;
  account.readReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ ...page, items: [] });
      }),
  );
  fireEvent.click(open());
  expect(back.isConnected).toBe(true);
  fireEvent.keyDown(open(), { key: "Escape" });
  await act(async () => finish());
  expect(back.isConnected).toBe(true);
  fireEvent.click(back);
  expect((await row()).getAttribute("aria-current")).toBe("true");
});

test("back to reactions keeps the opened row at its viewport offset after insertion", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const first = { post: { ...root, message: "First reaction" }, at: 110 };
  const selected = { post: { ...reply, message: "Offset reaction" }, at: 100 };
  const page = { membership: "0", items: [first, selected], next: null };
  account.readReceivedReactions.mockResolvedValue(page);
  const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  onTestFinished(() => {
    geometry.mockRestore();
  });
  geometry.mockImplementation(function (this: HTMLElement) {
    if (this.matches(".collection-rows")) return new DOMRect(0, 20, 320, 400);
    const list = this.closest(".collection-rows");
    if (!list || !this.matches("[data-collection-post]")) return new DOMRect();
    const index = [...list.querySelectorAll("[data-collection-post]")].indexOf(
      this,
    );
    return new DOMRect(0, 20 + 100 * index - list.scrollTop, 320, 100);
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const row = () => screen.findByRole("button", { name: /Offset reaction/ });
  const opened = await row();
  (opened.closest(".collection-rows") as HTMLElement).scrollTop = 73;
  expect(opened.getBoundingClientRect().top).toBe(47);
  fireEvent.click(opened);
  const back = await screen.findByRole("button", { name: "Back to reactions" });
  account.readReceivedReactions.mockResolvedValue({
    ...page,
    items: [
      {
        post: { ...root, id: "z".repeat(26), message: "New reaction" },
        at: 120,
      },
      ...page.items,
    ],
  });
  await act(async () => {
    for (const [notify] of account.subscribeToReactionActivity.mock.calls)
      notify();
  });
  fireEvent.click(back);
  const returned = await row();
  expect(document.activeElement === returned).toBe(true);
  expect(returned.getBoundingClientRect().top).toBe(47);
});

test.each(["neighbor", "empty", "pending", "late neighbor"])(
  "back to reactions after removal restores the neighbor or empty state (%s)",
  async (mode) => {
    const neighbor = mode.endsWith("neighbor");
    resizeWorkspace(1440);
    const { account } = fixture();
    let finish!: () => void;
    if (mode === "pending" || mode === "late neighbor")
      account.refreshReceivedReactions.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve("updated");
          }),
      );
    const survivor = {
      post: { ...root, message: "Adjacent reaction" },
      at: 90,
    };
    const page = { membership: "0", next: null };
    account.readReceivedReactions.mockResolvedValue({
      ...page,
      items: [
        { post: { ...reply, message: "Vanishing reaction" }, at: 100 },
        survivor,
      ],
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Reactions to my messages" }),
    );
    const row = await screen.findByRole("button", {
      name: /Vanishing reaction/,
    });
    (row.closest(".collection-rows") as HTMLElement).scrollTop = 73;
    fireEvent.click(row);
    const back = await screen.findByRole("button", {
      name: "Back to reactions",
    });
    account.readReceivedReactions.mockResolvedValue({
      ...page,
      items: mode === "neighbor" ? [survivor] : [],
    });
    await act(async () => {
      for (const [notify] of account.subscribeToReactionActivity.mock.calls)
        notify();
    });
    fireEvent.click(back);
    if (mode === "pending" || mode === "late neighbor") {
      await screen.findByText("Loading reactions…");
      if (neighbor)
        account.readReceivedReactions.mockResolvedValue({
          ...page,
          items: [
            {
              post: { ...root, id: "z".repeat(26), message: "New reaction" },
              at: 120,
            },
            survivor,
          ],
        });
      await act(async () => finish());
    }
    const target = neighbor
      ? await screen.findByRole("button", { name: /Adjacent reaction/ })
      : await screen.findByRole("heading", { name: "No reactions yet" });
    if (neighbor)
      expect(target.closest(".collection-rows")?.scrollTop).toBe(73);
    expect(document.activeElement === target).toBe(true);
  },
);

test.each(["ready", "cancel", "slow"])(
  "switching from Saved waits for the local reaction page (%s)",
  async (mode) => {
    resizeWorkspace(1440);
    const { account } = fixture();
    const saved = await screen.findByRole("button", { name: "Saved messages" });
    fireEvent.click(saved);
    const previous = await screen.findByRole("button", {
      name: /Saved reply preview/,
    });
    const page = {
      membership: "0",
      items: [{ post: { ...root, message: "Local reaction" }, at: 100 }],
      next: null,
    };
    let release!: (value: typeof page) => void;
    const local = new Promise<typeof page>((resolve) => {
      release = resolve;
    });
    account.readReceivedReactions.mockReturnValueOnce(local);
    account.refreshReceivedReactions.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(
      screen.getByRole("button", { name: "Reactions to my messages" }),
    );
    expect(previous.isConnected).toBe(true);
    expect(screen.queryByRole("heading", { name: "Reactions" })).toBeNull();
    if (mode === "cancel") fireEvent.click(saved);
    if (mode === "slow") await screen.findByText("Loading reactions…");
    await act(async () => release(page));
    expect(previous.isConnected).toBe(false);
    if (mode === "cancel") {
      expect(screen.queryByRole("heading", { name: "Reactions" })).toBeNull();
      expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
      expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
    } else {
      expect(
        screen.getByRole("button", { name: /Local reaction/ }),
      ).toBeTruthy();
      expect(account.readReceivedReactions).toHaveBeenCalledTimes(1);
      expect(account.refreshReceivedReactions).toHaveBeenCalledTimes(1);
    }
  },
);

test("a slow reaction refresh shows progress above usable rows after the collection delay", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const first = {
    membership: "0",
    items: [{ post: { ...root, message: "Cached reaction" }, at: 70 }],
    next: null,
  };
  let release!: (page: typeof first) => void;
  let finish!: (result: "updated") => void;
  account.readReceivedReactions.mockResolvedValue(first).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  account.refreshReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  await waitFor(() => expect(release).toBeDefined());
  expect(screen.queryByText("Loading reactions…")).toBeNull();
  await act(async () => release(first));
  const row = await screen.findByRole("button", { name: /Cached reaction/ });
  row.focus();
  const list = row.closest<HTMLElement>(".collection-rows");
  if (!list) throw new Error("Missing reaction list");
  Object.defineProperty(list, "clientHeight", { value: 120 });
  list.scrollTop = 40;
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => {
    const visible = list.querySelector(
      ".panel-state--refresh:not([data-quiet])",
    );
    return new DOMRect(0, (visible ? 32 : 0) - list.scrollTop, 300, 180);
  });
  const before = row.getBoundingClientRect().top;
  expect(screen.queryByText("Updating the list…")).toBeNull();
  const notice = await screen.findByText(
    "Updating the list…",
    {},
    { timeout: 4500 },
  );
  expect(
    notice.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(document.activeElement).toBe(row);
  expect(row.getBoundingClientRect().top).toBe(before);
  await act(async () => finish("updated"));
  expect(screen.queryByText("Updating the list…")).toBeNull();
  expect(row.getBoundingClientRect().top).toBe(before);
  expect(document.activeElement).toBe(row);
});

test.each(["failure", "success", "interim"])(
  "reaction paging keeps focus after a queued refresh (%s)",
  async (mode) => {
    const failed = mode === "failure";
    resizeWorkspace(1440);
    const { account } = fixture();
    const first = {
      membership: "0",
      items: [{ post: { ...root, message: "First reaction" }, at: 70 }],
      next: { at: 70, id: root.id },
    };
    let refresh!: () => void;
    let finish!: () => void;
    account.refreshReceivedReactions.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          refresh = () =>
            failed ? reject(new Error("network")) : resolve("updated");
        }),
    );
    account.readReceivedReactions.mockResolvedValueOnce(first);
    if (mode === "interim")
      account.readReceivedReactions.mockResolvedValueOnce({
        ...first,
        next: null,
      });
    if (!failed)
      account.readReceivedReactions.mockResolvedValueOnce({
        ...first,
        items: [
          {
            post: { ...root, id: "x".repeat(26), message: "Refreshed head" },
            at: 80,
          },
          ...first.items,
        ],
      });
    account.readReceivedReactions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              membership: "0",
              items: [
                { post: { ...reply, message: "Final reaction" }, at: 20 },
              ],
              next: null,
            });
        }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Reactions to my messages" }),
    );
    const load = await screen.findByRole("button", { name: "Load more" });
    load.focus();
    fireEvent.click(load);
    if (mode === "interim")
      await act(async () => {
        for (const [notify] of account.subscribeToReactionActivity.mock.calls)
          notify();
      });
    await act(async () => refresh());
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => finish());
    const appended = await screen.findByRole("button", {
      name: /Final reaction/,
    });
    expect(document.activeElement === appended).toBe(true);
  },
);

test("reaction paging retry rebuilds a failed refreshed head before appending", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const cached = {
    membership: "0",
    items: [{ post: { ...root, message: "First reaction" }, at: 70 }],
    next: { at: 70, id: root.id },
  };
  const cursor = { at: 100, id: "z".repeat(26) };
  let finish!: () => void;
  account.refreshReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve("updated");
      }),
  );
  const read = account.readReceivedReactions;
  read
    .mockResolvedValueOnce(cached)
    .mockRejectedValueOnce(new Error("storage"))
    .mockResolvedValueOnce({
      ...cached,
      items: [
        { post: { ...root, id: cursor.id, message: "New reaction" }, at: 100 },
      ],
      next: cursor,
    })
    .mockImplementation(async (_team, next, _limit, retained) => {
      if (retained) return { ...cached, items: [], next: null };
      if (!next) throw new Error("Missing continuation cursor");
      return {
        ...cached,
        items: [{ post: { ...reply, message: "Older reaction" }, at: 20 }],
        next: null,
      };
    });
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const load = await screen.findByRole("button", { name: "Load more" });
  load.focus();
  fireEvent.click(load);
  await act(async () => finish());
  await waitFor(() =>
    expect(
      document.activeElement?.classList.contains("page-edge__action"),
    ).toBe(true),
  );
  const retry = document.activeElement as HTMLButtonElement;
  expect(retry.textContent).toBe("Try again");
  fireEvent.click(retry);
  await waitFor(() => expect(read).toHaveBeenLastCalledWith(winter, cursor));
  const appended = await screen.findByRole("button", {
    name: /Older reaction/,
  });
  await waitFor(() => expect(document.activeElement === appended).toBe(true));
  expect(account.refreshReceivedReactions).toHaveBeenCalledTimes(1);
});

test("the visible reactions edge reads the next local page offline", async () => {
  resizeWorkspace(1440);
  const markers = observePageMarkers();
  const { account } = fixture();
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    act(() => window.dispatchEvent(new Event("offline")));
    const read = account.readReceivedReactions;
    const cursor = { at: 70, id: root.id };
    read.mockResolvedValue({
      membership: "0",
      items: [{ post: { ...root, message: "First reaction" }, at: 70 }],
      next: cursor,
    });
    const opener = await screen.findByRole("button", {
      name: "Reactions to my messages",
    });
    await act(async () => {
      fireEvent.click(opener);
    });
    const load = screen.getByRole("button", { name: "Load more" });
    const visible = markers.get(load);
    if (!visible) throw new Error("Missing reaction page observer");
    read.mockResolvedValueOnce({
      membership: "0",
      items: [{ post: { ...reply, message: "Older reaction" }, at: 20 }],
      next: null,
    });
    await act(async () => visible());
    expect(read).toHaveBeenLastCalledWith(winter, cursor);
    expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Older reaction/ })).toBeTruthy();
    expect(markers.has(load)).toBe(false);
  } finally {
    online.mockRestore();
  }
});

test("reaction paging returns focus to retry and then the first appended post", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const first = {
    membership: "0",
    items: [{ post: { ...root, message: "First reaction" }, at: 70 }],
    next: { at: 70, id: root.id },
  };
  account.readReceivedReactions.mockResolvedValue(first);
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const load = await screen.findByRole("button", { name: "Load more" });
  await waitFor(() =>
    expect(
      account.readReceivedReactions.mock.calls.length,
    ).toBeGreaterThanOrEqual(2),
  );
  account.readReceivedReactions
    .mockRejectedValueOnce(new Error("storage"))
    .mockResolvedValueOnce({
      membership: "0",
      items: [{ post: { ...reply, message: "Older reaction" }, at: 20 }],
      next: null,
    });
  load.focus();
  fireEvent.click(load);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  const older = await screen.findByRole("button", { name: /Older reaction/ });
  expect(document.activeElement).toBe(older);
});

test("pressing a modifier while Reactions opens does not cancel keyboard activation", async () => {
  resizeWorkspace(1440);
  const keyboard = userEvent.setup();
  const { account } = fixture();
  const page = {
    membership: "0",
    items: [{ post: { ...root, message: "Accessible reaction" }, at: 70 }],
    next: null,
  };
  let finish!: () => void;
  account.readReceivedReactions.mockResolvedValue(page).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(page);
      }),
  );
  const entry = await screen.findByRole("button", {
    name: "Reactions to my messages",
  });
  entry.focus();
  await keyboard.keyboard("{Enter}{Shift}");
  await act(async () => finish());
  expect(
    screen.getByRole("button", { name: /Accessible reaction/ }),
  ).toBeTruthy();
});

test.each(["Escape", "tooltip", "switcher", "unread", "next thread"])(
  "canceling a pending Reactions open via %s leaves Threads visible",
  async (via) => {
    resizeWorkspace(1440);
    const { account } = fixture();
    let finish!: () => void;
    account.readReceivedReactions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ membership: "0", items: [], next: null });
        }),
    );
    if (via === "next thread")
      account.readFollowedThreads.mockResolvedValue({
        items: [
          inboxItem(root),
          inboxItem({ ...root, id: "z".repeat(26), message: "Another topic" }),
        ],
        nextBefore: null,
      });
    const threads = await screen.findByRole("button", { name: /^Threads/ });
    fireEvent.click(threads);
    const entry = await screen.findByRole("button", {
      name: "Reactions to my messages",
    });
    expect(threads.getAttribute("aria-current")).toBe("page");
    const followed =
      via === "unread"
        ? await screen.findByRole("tab", { name: "Followed threads" })
        : null;
    followed?.focus();
    const first =
      via === "next thread"
        ? await screen.findByRole("button", { name: /Published root/ })
        : null;
    if (first) {
      fireEvent.click(first);
      await waitFor(() =>
        expect(first.getAttribute("aria-current")).toBe("true"),
      );
      first.focus();
      account.readThreadWindow
        .mockClear()
        .mockImplementation(() => new Promise(() => {}));
    }
    if (via === "tooltip") {
      const stop = observeTextTooltips(window);
      onTestFinished(() => {
        stop();
        document.documentElement.removeAttribute("data-keyboard-navigation");
      });
      const rect = new DOMRect(100, 50, 24, 24);
      vi.spyOn(entry, "getClientRects").mockReturnValue(
        Object.assign([rect], { item: () => rect }),
      );
      document.documentElement.setAttribute("data-keyboard-navigation", "");
      entry.focus();
      await userEvent.setup().keyboard("{Enter}");
      expect(document.querySelector<HTMLElement>(".text-tooltip")?.hidden).toBe(
        false,
      );
    } else fireEvent.click(entry);
    expect(threads.getAttribute("aria-current")).toBe("page");
    if (first) {
      fireEvent.keyDown(first, { key: "ArrowDown" });
      await waitFor(() => expect(account.readThreadWindow).toHaveBeenCalled());
    } else if (followed) {
      fireEvent.keyDown(followed, { key: "ArrowRight" });
      await screen.findByRole("tab", { name: /^Unread/, selected: true });
    } else if (via === "switcher") {
      fireEvent.keyDown(document, findChannelShortcut);
      await screen.findByRole("dialog", { name: "Find a channel" });
    } else fireEvent.keyDown(entry, { key: "Escape" });
    if (via === "tooltip")
      expect(document.querySelector<HTMLElement>(".text-tooltip")?.hidden).toBe(
        true,
      );
    await act(async () => finish());
    if (via === "switcher") fireEvent.keyDown(document, findChannelShortcut);
    expect(threads.getAttribute("aria-current")).toBe("page");
    expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Reactions" })).toBeNull();
  },
);

test("reactions from the Threads list use the main area even with a retained channel", async () => {
  resizeWorkspace(1440);
  fixture();
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const heading = await screen.findByRole("heading", { name: "Reactions" });
  expect(
    heading.closest(".reactions-pane")?.hasAttribute("data-standalone"),
  ).toBe(true);
});

test("the opposite arrow cancels a pending compact Reactions switch", async () => {
  resizeWorkspace(390);
  const { account } = fixture();
  account.readReactionActivity.mockResolvedValue({
    membership: "0",
    hasNew: false,
    compactTab: "mentions",
    seenThrough: 50,
  });
  let finish!: () => void;
  account.readReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ membership: "0", items: [], next: null });
      }),
  );
  const entry = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(entry.hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(entry);
  const mentions = await screen.findByRole("tab", {
    name: "Mentions",
    selected: true,
  });
  mentions.focus();
  await userEvent.setup().keyboard("{ArrowRight}{ArrowLeft}");
  await act(async () => finish());
  expect(account.readReceivedReactions).toHaveBeenCalledOnce();
  expect(mentions.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(mentions);
  expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
});

test.each(["tab", "search", "interim"])(
  "reaction tabs retain selection and scrolling without stealing focus from %s when SQLite returns",
  async (target) => {
    const resize = resizeWorkspace(1440);
    const { account } = fixture();
    account.openRecentMentions.mockResolvedValue({
      readPage: vi.fn().mockResolvedValue({
        items: [],
        nextPage: null,
        firstInaccessiblePostTime: 0,
      }),
      filterKey: "mentions",
    });
    const page = {
      membership: "0",
      items: [{ post: { ...reply, message: "Current reaction" }, at: 100 }],
      next: null,
    };
    account.readReceivedReactions.mockResolvedValue(page);
    fireEvent.click(
      await screen.findByRole("button", { name: "Reactions to my messages" }),
    );
    const row = () => screen.findByRole("button", { name: /Current reaction/ });
    fireEvent.click(await row());
    fireEvent.click(
      await screen.findByRole("button", { name: "Back to reactions" }),
    );
    const restored = await row();
    expect(restored.getAttribute("aria-current")).toBe("true");
    resize(390);
    const pane = restored.closest(".collection-rows") as HTMLElement;
    pane.scrollTop = 39;
    restored.focus();
    fireEvent.click(await screen.findByRole("tab", { name: "Mentions" }));
    const mentions = await screen.findByRole("tab", {
      name: "Mentions",
      selected: true,
    });
    await waitFor(() => expect(document.activeElement === mentions).toBe(true));
    let finish!: () => void;
    if (target === "interim") {
      account.readReceivedReactions.mockResolvedValueOnce({
        ...page,
        items: [],
      });
      account.refreshReceivedReactions.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve("updated");
          }),
      );
    } else
      account.readReceivedReactions.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(page);
          }),
      );
    fireEvent.keyDown(mentions, { key: "ArrowRight" });
    if (target === "interim") {
      const pending = await screen.findByText("Loading reactions…");
      // A real viewport clamps the scroll offset when the list is empty.
      (pending.closest(".collection-rows") as HTMLElement).scrollTop = 0;
    }
    fireEvent.keyDown(
      await screen.findByRole("tab", { name: "Reactions", selected: true }),
      { key: "ArrowLeft" },
    );
    await act(async () => finish());
    account.readReceivedReactions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(page);
        }),
    );
    fireEvent.keyDown(
      await screen.findByRole("tab", { name: "Mentions", selected: true }),
      { key: "ArrowRight" },
    );
    const tab = await screen.findByRole("tab", {
      name: "Reactions",
      selected: true,
    });
    await waitFor(() => expect(document.activeElement === tab).toBe(true));
    const control =
      target === "tab"
        ? tab
        : await screen.findByRole("button", { name: "Search" });
    control.focus();
    await act(async () => finish());
    const current = await row();
    expect(current.getAttribute("aria-current")).toBe("true");
    expect(current.closest(".collection-rows")?.scrollTop).toBe(39);
    expect(document.activeElement === control).toBe(true);
  },
);

test("the desktop toolbar puts reactions before mentions and saved messages", async () => {
  const resize = resizeWorkspace(741);
  fixture();
  const reactions = await screen.findByRole("button", {
    name: "Reactions to my messages",
  });
  const mentions = reactions.nextElementSibling;
  expect(mentions?.getAttribute("aria-label")).toBe("Mentions");
  expect(mentions?.nextElementSibling?.getAttribute("aria-label")).toBe(
    "Saved messages",
  );
  resize(740);
  expect(reactions.isConnected).toBe(false);
  await screen.findByRole("button", { name: "Mentions and reactions" });
});

test("closing reactions returns focus to the compact entry while the initial tab is pending", async () => {
  const resize = resizeWorkspace(741);
  const { account } = fixture();
  let finish!: () => void;
  account.readReactionActivity.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            membership: "0",
            hasNew: false,
            compactTab: "reactions",
            seenThrough: 50,
          });
      }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  resize(740);
  const tab = await screen.findByRole("tab", {
    name: "Reactions",
    selected: true,
  });
  tab.focus();
  fireEvent.keyDown(tab, { key: "Escape" });
  const compact = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  expect(document.activeElement === compact).toBe(true);
  fireEvent.click(compact);
  expect(screen.queryByRole("tab")).toBeNull();
  await act(async () => finish());
  expect(document.activeElement === compact).toBe(true);
  fireEvent.click(compact);
  expect(
    await screen.findByRole("tab", { name: "Reactions", selected: true }),
  ).toBeTruthy();
});

test("closing reactions after both breakpoints restores the remounted desktop trigger", async () => {
  const resize = resizeWorkspace(741);
  fixture();
  const opener = () =>
    screen.findByRole("button", { name: "Reactions to my messages" });
  fireEvent.click(await opener());
  resize(740);
  await screen.findByRole("tab", { name: "Reactions", selected: true });
  resize(741);
  fireEvent.keyDown(await screen.findByRole("heading", { name: "Reactions" }), {
    key: "Escape",
  });
  const button = await opener();
  await waitFor(() => expect(document.activeElement === button).toBe(true));
});

test.each(["ready", "refreshing", "search"])(
  "removing the only reaction row respects the active control (%s)",
  async (mode) => {
    resizeWorkspace(1440);
    const { account } = fixture();
    let finish!: () => void;
    if (mode !== "ready")
      account.refreshReceivedReactions.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve("updated");
          }),
      );
    account.readReceivedReactions.mockResolvedValue({
      membership: "0",
      items: [{ post: { ...root, message: "Last reaction" }, at: 70 }],
      next: null,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Reactions to my messages" }),
    );
    (await screen.findByRole("button", { name: /Last reaction/ })).focus();
    account.readReceivedReactions.mockResolvedValue({
      membership: "0",
      items: [],
      next: null,
    });
    await act(async () => {
      for (const [notify] of account.subscribeToReactionActivity.mock.calls)
        notify();
    });
    const control =
      mode === "search"
        ? await screen.findByRole("button", { name: "Search" })
        : undefined;
    control?.focus();
    if (mode !== "ready") await act(async () => finish());
    const empty = await screen.findByRole("heading", {
      name: "No reactions yet",
    });
    expect(document.activeElement === (control ?? empty)).toBe(true);
  },
);

test("received reactions keep the focused post through a resize and restore focus to the visible trigger", async () => {
  const resize = resizeWorkspace(741);
  const { account } = fixture();
  account.readReceivedReactions.mockResolvedValue({
    membership: "0",
    items: [{ post: { ...root, message: "One reaction" }, at: 70 }],
    next: null,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Reactions to my messages" }),
  );
  const row = await screen.findByRole("button", { name: /One reaction/ });
  row.focus();
  resize(740);
  expect(
    await screen.findByRole("tab", { name: "Reactions", selected: true }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(row);
  resize(741);
  expect(screen.queryByRole("tab", { name: "Reactions" })).toBeNull();
  expect(document.activeElement).toBe(row);
  resize(740);
  (
    await screen.findByRole("tab", { name: "Reactions", selected: true })
  ).focus();
  resize(741);
  expect(document.activeElement).toBe(
    await screen.findByRole("heading", { name: "Reactions" }),
  );
  resize(740);
  expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
  expect(account.setCompactActivityTab).not.toHaveBeenCalled();
  fireEvent.keyDown(row, { key: "Escape" });
  const compact = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(document.activeElement).toBe(compact));
});

test.each(
  isAndroid ? ["channel drawer", "full-screen search"] : ["full-screen search"],
)(
  "the %s only acknowledges reactions visible before it opened",
  async (cover) => {
    vi.stubGlobal("innerWidth", 390);
    resizeWorkspace(390);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { account } = fixture();
    account.readReactionActivity.mockResolvedValue({
      membership: "0",
      seenThrough: 1,
      compactTab: "reactions",
      hasNew: false,
    });
    const show = (at: number) =>
      account.readReceivedReactions.mockResolvedValue({
        membership: "0",
        items: [{ post: { ...root, message: "Covered reaction " + at }, at }],
        next: null,
      });
    show(70);
    fireEvent.click(
      await screen.findByRole("button", { name: "Mentions and reactions" }),
    );
    await screen.findByRole("button", { name: /Covered reaction 70/ });
    const drawer = cover === "channel drawer";
    fireEvent.click(
      await screen.findByRole("button", {
        name: drawer ? "Open channels" : "Search",
      }),
    );
    if (!drawer)
      await waitFor(() =>
        expect(
          document.querySelector("dialog[open][data-covers-viewport]"),
        ).toBeTruthy(),
      );
    show(80);
    await act(async () => {
      for (const [notify] of account.subscribeToReactionActivity.mock.calls)
        notify();
    });
    expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
    if (drawer)
      fireEvent.click(await screen.findByRole("button", { name: "Home" }));
    else {
      const dialog = within(screen.getByRole("dialog"));
      fireEvent.change(dialog.getByRole("combobox"), {
        target: { value: "window" },
      });
      fireEvent.click(dialog.getByRole("button", { name: "Search" }));
    }
    await waitFor(() =>
      expect(account.markReactionActivitySeen).toHaveBeenCalledExactlyOnceWith(
        winter,
        70,
        "0",
      ),
    );
  },
);

test("received reactions remember the compact tab across visits and a fresh workspace", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
  const { account, view } = fixture();
  account.openRecentMentions.mockResolvedValue({
    readPage: vi.fn().mockResolvedValue({
      items: [],
      nextPage: null,
      firstInaccessiblePostTime: 0,
    }),
    filterKey: "mentions",
  });
  const open = async () =>
    fireEvent.click(
      await screen.findByRole("button", { name: /^Mentions and reactions/ }),
    );
  await open();
  const checkPanel = async (name: string) => {
    const tab = await screen.findByRole("tab", { name, selected: true });
    const panel = screen.getByRole("tabpanel", { name });
    expect(tab.id).toBeTruthy();
    expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
    expect(panel.id).toBeTruthy();
    for (const button of screen.getAllByRole("tab"))
      expect(button.getAttribute("aria-controls")).toBe(panel.id);
  };
  await checkPanel("Mentions");
  expect(screen.queryByRole("button", { name: /^Reactions to my/ })).toBeNull();
  fireEvent.keyDown(
    await screen.findByRole("tab", { name: "Mentions", selected: true }),
    { key: "End" },
  );
  const selected = () =>
    screen.findByRole("tab", { name: /^Reactions/, selected: true });
  await checkPanel("Reactions");
  fireEvent.keyDown(await selected(), { key: "Escape" });
  expect(account.setCompactActivityTab).toHaveBeenCalledWith(
    winter,
    "reactions",
    "0",
  );
  await open();
  await selected();
  view.unmount();
  const fresh = fixture().account;
  fresh.readReactionActivity.mockResolvedValue({
    membership: "0",
    seenThrough: 50,
    compactTab: "reactions",
    hasNew: false,
  });
  await open();
  await selected();
  expect(fresh.openRecentMentions).not.toHaveBeenCalled();
});

test("reopening Mentions at the head checks page zero after filtered pages", async () => {
  resizeWorkspace(1440);
  const { account } = fixture();
  const readPage = vi
    .fn()
    .mockResolvedValueOnce({
      items: [{ ...reply, message: "Match on page four" }],
      page: 4,
      nextPage: 5,
      firstInaccessiblePostTime: 0,
    })
    .mockResolvedValue({
      items: [{ ...root, message: "New mention" }],
      page: 0,
      nextPage: null,
      firstInaccessiblePostTime: 0,
    });
  account.openRecentMentions.mockResolvedValue({
    readPage,
    filterKey: "mentions",
  });
  const entry = await screen.findByRole("button", { name: "Mentions" });
  fireEvent.click(entry);
  const row = await screen.findByRole("button", { name: /Match on page four/ });
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 300, 70),
  );
  fireEvent.click(entry);
  fireEvent.click(entry);
  await screen.findByRole("button", { name: /New mention/ });
  expect(readPage.mock.calls.map(([page]) => page)).toEqual([0, 0]);
  expect(
    screen.queryByRole("button", { name: "Load newer mentions" }),
  ).toBeNull();
});

test("opens a mentioned reply and returns to its row, scroll position and toolbar opener", async () => {
  const { account } = fixture();
  const readPage = vi.fn().mockResolvedValue({
    items: [{ ...reply, message: "A mention for @reader" }],
    nextPage: null,
    firstInaccessiblePostTime: 0,
  });
  account.openRecentMentions.mockResolvedValue({
    readPage,
    filterKey: "mentions",
  });
  const trigger = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.click(trigger);
  const row = await screen.findByRole("button", {
    name: /A mention for @reader/,
  });
  const list = row.closest(".collection-rows") as HTMLElement;
  list.scrollTop = 19;
  fireEvent.click(row);
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(thread).findByText(reply.message)).toBeTruthy();
  expect(account.readPostAnchor).toHaveBeenCalledWith(
    reply.id,
    expect.any(AbortSignal),
    reply.channelId,
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to mentions" }));
  const restored = await screen.findByRole("button", {
    name: /A mention for @reader/,
  });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(restored.getAttribute("aria-current")).toBe("true");
  expect(restored.closest(".collection-rows")?.scrollTop).toBe(19);
  expect(readPage).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("a temporary mention read failure is distinct from empty and retries the same query", async () => {
  const { account } = fixture();
  const readPage = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValue({
      items: [],
      page: 0,
      nextPage: null,
      firstInaccessiblePostTime: 0,
    });
  account.openRecentMentions.mockResolvedValue({
    readPage,
    filterKey: "mentions",
  });
  const trigger = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.click(trigger);
  const pane = within(
    await screen.findByRole("complementary", {
      name: "Mentions and reactions",
    }),
  );
  await pane.findByRole("alert");
  expect(pane.queryByText("No mentions yet")).toBeNull();
  const retry = pane.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  await pane.findByText("No mentions yet");
  expect(document.activeElement).toBe(
    pane.getByRole("heading", { name: "Mentions and reactions" }),
  );
  expect(account.openRecentMentions).toHaveBeenCalledTimes(1);
  expect(readPage.mock.calls.map((call) => call[0])).toEqual([0, 0]);
});

test("keyboard pagination returns to retry after a refusal and focuses the first new mention", async () => {
  const { account } = fixture();
  const first = { ...root, message: "First mention" };
  const second = { ...reply, message: "Earlier mention" };
  const readPage = vi
    .fn()
    .mockResolvedValueOnce({
      items: [first],
      page: 0,
      nextPage: 1,
      firstInaccessiblePostTime: 0,
    })
    .mockRejectedValueOnce(new TypeError("connection lost"))
    .mockResolvedValueOnce({
      items: [first, second],
      page: 1,
      nextPage: null,
      firstInaccessiblePostTime: 0,
    });
  account.openRecentMentions.mockResolvedValue({
    readPage,
    filterKey: "mentions",
  });
  const trigger = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.click(trigger);
  const pane = within(
    await screen.findByRole("complementary", {
      name: "Mentions and reactions",
    }),
  );
  const next = await pane.findByRole("button", {
    name: "Load earlier mentions",
  });
  next.focus();
  fireEvent.click(next);
  const retry = await pane.findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  const item = await pane.findByRole("button", { name: /Earlier mention/ });
  expect(document.activeElement).toBe(item);
  expect(readPage.mock.calls.map(([index]) => index)).toEqual([0, 1, 1]);
});

test("mentions paint immediately, resolve a repeated outside channel once and forget a previous view's late name", async () => {
  const { account } = fixture();
  const outside = "v".repeat(26);
  const identity = {
    id: outside,
    kind: "P" as const,
    teamId: summer,
    name: "release",
    displayName: "Release team",
    deleteAt: 0,
  };
  let finish!: (value: typeof identity) => void;
  account.readChannelIdentity.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  account.openRecentMentions.mockResolvedValue({
    filterKey: "mentions",
    readPage: vi.fn().mockResolvedValue({
      items: [
        { ...root, channelId: outside },
        { ...reply, channelId: outside },
      ],
      page: 0,
      nextPage: null,
      firstInaccessiblePostTime: 0,
    }),
  });
  const open = await screen.findByRole("button", {
    name: "Mentions and reactions",
  });
  await waitFor(() => expect(open.hasAttribute("disabled")).toBe(false));
  fireEvent.click(open);
  await screen.findByText(root.message);
  await screen.findByText(reply.message);
  expect(account.readChannelIdentity).toHaveBeenCalledTimes(1);
  const old = account.readChannelIdentity.mock.calls[0][1];
  fireEvent.keyDown(window, { key: "Escape" });
  expect(old?.aborted).toBe(true);
  account.readChannelIdentity.mockResolvedValueOnce({
    ...identity,
    displayName: "New team",
  });
  fireEvent.click(open);
  const pane = within(
    await screen.findByRole("complementary", {
      name: "Mentions and reactions",
    }),
  );
  await waitFor(() => expect(pane.getAllByText(/# New team/)).toHaveLength(2));
  await act(async () => finish(identity));
  expect(pane.queryByText(/Release team/)).toBeNull();
  expect(account.readChannelIdentity).toHaveBeenCalledTimes(2);
});
