import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { outgoingRowState } from "../mattermost/outgoing-row-state.ts";
import {
  jumpPaths,
  longThreadTitle,
  openLongThread,
  scrollPaths,
} from "./long-thread.test-utils.ts";
import {
  fixture,
  root as parent,
  reply,
  user,
} from "./navigation-app.test-utils.tsx";

import {
  deliveredReply,
  holdDeliveredReply,
} from "./thread-history.test-utils.ts";

type Thread = Awaited<ReturnType<typeof openLongThread>>;

async function expectRead(thread: Thread) {
  const { account, marker, pane, last, release, sentAt, path, shortened } =
    thread;
  const restricted = path === "restricted slice";
  const cold = path === "delayed opening";
  await waitFor(() =>
    expect(account.readThreadPage).toHaveBeenCalledTimes(
      path === "repeat after error" || restricted ? 3 : 2,
    ),
  );
  if (path === "failed older page") {
    const earlier = marker("up");
    if (!earlier) throw Error("Missing older edge");
    await act(async () => earlier());
    await pane.findByText(/Couldn’t load earlier replies/);
  }
  if (cold || path === "scroll" || path === "failed older page")
    expect(sentAt).toHaveLength(0);
  await act(async () => release());
  await waitFor(() => expect(sentAt).toHaveLength(1));
  expect(sentAt[0]).toBeGreaterThanOrEqual(last.createAt);
  if (shortened) expect(sentAt[0]).toBe(last.createAt);
  expect(pane.getByText(last.message)).toBeTruthy();
}

async function checkLostReceipt(thread: Thread) {
  const { account, pane, last, release, sentAt, path } = thread;
  await act(async () => release());
  fireEvent.focus(window);
  if (path === "lost jump") {
    await waitFor(() => expect(sentAt).toHaveLength(2));
    expect(sentAt[1]).toBe(last.createAt + 1);
    expect(
      pane.queryByRole("button", { name: "Check read status" }),
    ).toBeNull();
  } else {
    await waitFor(() =>
      expect(account.readThreadPage.mock.calls.length).toBeGreaterThan(2),
    );
    expect(sentAt).toHaveLength(1);
    expect(
      pane.getByRole("button", { name: "Check read status" }),
    ).toBeTruthy();
  }
  expect(account.readFollowedThreadState).toHaveBeenCalled();
  expect(pane.getByText(last.message)).toBeTruthy();
}

test.each(jumpPaths)(longThreadTitle, async (path) => {
  const thread = await openLongThread(path);
  const { account, feed, marker, pane, release, rows, sentAt, last } = thread;
  const mounted = path === "mounted stale end";
  const restricted = path === "restricted slice";
  const button = pane.getByRole("button", { name: "Jump to latest reply" });
  if (mounted) {
    Object.defineProperties(feed, {
      scrollHeight: {
        get: () =>
          feed.querySelector(`[data-post-id="${rows[449].id}"]`) ? 1200 : 600,
      },
      clientHeight: { get: () => 250 },
    });
    feed.scrollTop = 350;
    const down = marker("down");
    if (!down) throw Error("Missing lower edge");
    await act(async () => down());
    await pane.findByText(rows[449].message);
    expect(account.readThreadPage).toHaveBeenCalledOnce();
    expect(button.hidden).toBe(false);
  }
  button.focus();
  fireEvent.click(button);
  if (path === "empty destination") {
    await pane.findByText("No replies yet.");
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(feed);
    return;
  }
  const composer = pane.getByRole("textbox", {
    name: "Reply in thread…",
  });
  if (path === "typing") composer.focus();
  const openingPages = restricted ? 2 : 1;
  await waitFor(() =>
    expect(account.readThreadPage).toHaveBeenCalledTimes(openingPages + 1),
  );
  const request = account.readThreadPage.mock.calls[openingPages][0];
  expect(request.direction).toBe("up");
  expect(request.cursor).toBeUndefined();
  expect(request.fromCreateAt).toBeUndefined();
  expect(sentAt).toHaveLength(0);
  await act(async () => release());
  await pane.findByText(last.message);
  expect(
    account.readThreadWindow.mock.calls.filter(
      ([q]) => q.position.kind === "after",
    ),
  ).toHaveLength(mounted ? 1 : 0);
  expect(document.activeElement).toBe(path === "typing" ? composer : feed);
  expect(button.hidden).toBe(true);

  if (path.startsWith("lost jump")) await checkLostReceipt(thread);
  else await expectRead(thread);
});

async function scrollPastRetainedPage({ account, feed, pane, rows }: Thread) {
  const forwardReads = () =>
    account.readThreadWindow.mock.calls.filter(
      ([query]) => query.position.kind === "after",
    );
  Object.defineProperties(feed, {
    scrollHeight: { get: () => 8000 },
    clientHeight: { get: () => 500 },
  });
  feed.scrollTop = 5000;
  fireEvent.scroll(feed);
  expect(forwardReads()).toHaveLength(1);
  expect(pane.queryByText(rows[429].message)).toBeNull();
  expect(pane.queryByText(/Loading replies/)).toBeNull();
  // A run of short replies can expose the next edge while the
  // opposite page still intersects the viewport.
  const firstKept = pane.getByText(rows[369].message).closest(".thread-reply");
  if (!firstKept) throw Error("Missing first page");
  const bounds = vi
    .spyOn(firstKept, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(0, 6950 - feed.scrollTop, 400, 20));
  feed.scrollTop = 6900;
  await act(async () => {
    fireEvent.scroll(feed);
  });
  expect(pane.queryByText(rows[429].message)).toBeNull();
  feed.scrollTop = 7000;
  await act(async () => {
    fireEvent.scroll(feed);
  });
  expect(bounds).toHaveBeenCalled();
  expect(forwardReads()).toHaveLength(2);
  expect(forwardReads()[1][0].position).toMatchObject({
    kind: "after",
    cursor: { id: rows[548].id },
  });
  expect(pane.getByText(rows[548].message)).toBeTruthy();
  expect(pane.queryByText(rows[549].message)).toBeNull();
  expect(pane.getByText(rows[429].message)).toBeTruthy();
  expect(pane.queryByText(rows[368].message)).toBeNull();
}

test.each(scrollPaths)(longThreadTitle, async (path) => {
  const thread = await openLongThread(path);
  const { account, feed, marker, pane, release, sentAt, last } = thread;
  if (path === "scroll") {
    expect(feed.querySelector(".thread-root, .thread-count")).toBeNull();
    for (const side of ["up", "down"])
      expect(
        feed.querySelector(`[data-thread-edge="${side}"]`)?.textContent,
      ).toBe("");
  }
  const button = pane.getByRole("button", { name: "Jump to latest reply" });
  fireEvent.wheel(feed, { deltaY: 400 });

  if (path === "scroll") await scrollPastRetainedPage(thread);
  for (let i = path === "scroll" ? 1 : 0; i < 2; i++) {
    const next = marker("down");
    if (!next) throw Error("Missing lower edge");
    await act(async () => next());
  }
  await pane.findByText(last.message);
  if (path === "scroll") feed.scrollTop = feed.scrollHeight - feed.clientHeight;
  fireEvent.scroll(feed);
  if (path === "repeat after error") {
    await pane.findByText(/Couldn’t load later replies/);
    expect(sentAt).toHaveLength(0);
    fireEvent.click(button);
    await waitFor(() =>
      expect(account.readThreadPage).toHaveBeenCalledTimes(3),
    );
    await act(async () => release());
  }
  expect(button.hidden).toBe(true);

  await expectRead(thread);
});

test("a long thread confirms the last reply in the same visit after offline gap", async () => {
  const { account, pane, last, sentAt } = await openLongThread("offline gap");
  const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    const jump = await pane.findByRole("button", {
      name: "Jump to last saved reply",
    });
    fireEvent.click(jump);
    await pane.findByText(last.message);
    expect(jump.hidden).toBe(true);
    expect(account.readThreadPage).toHaveBeenCalledOnce();
    expect(sentAt).toHaveLength(0);
  } finally {
    network.mockRestore();
  }
});

test("a long thread confirms the last reply in the same visit after delayed opening", async () => {
  const thread = await openLongThread("delayed opening");
  await expectRead(thread);
});

test("confirming the end retires a failed jump before the next inline send", async () => {
  const { account } = fixture();
  Object.assign(account, {
    getOutgoingPostState: (post: Parameters<typeof outgoingRowState>[0]) =>
      outgoingRowState(post, undefined, true),
    retireDeliveredPosts: async () => 0,
  });
  const item = {
    id: parent.id,
    post: parent,
    participantIds: [],
    unreadMentions: 0,
    isUrgent: false,
    following: true as const,
    replyCount: 2,
    lastReplyAt: reply.createAt + 1,
    lastViewedAt: reply.createAt + 1,
    unreadReplies: 0,
  };
  account.readFollowedThreads.mockResolvedValue({
    items: [item],
    nextBefore: null,
  });
  account.readFollowedThreadState.mockResolvedValue(item);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { own } = holdDeliveredReply(
    account,
    parent,
    reply,
    false,
    held,
    false,
  );
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Published root/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(own.message);
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
  const feed = pane.getByRole("region", { name: "Replies" });
  Object.defineProperties(feed, {
    clientHeight: { value: 300 },
    scrollHeight: { value: 800 },
  });
  feed.scrollTop = 320;
  fireEvent.scroll(feed);
  const jump = { name: "Jump to latest reply" };
  const error = "Couldn’t load the latest replies.";
  account.readThreadPage.mockRejectedValueOnce(Error("Jump failed"));
  fireEvent.click(pane.getByRole("button", jump));
  await pane.findByText(error);
  await act(async () => release());
  await waitFor(() => expect(pane.queryByText(error)).toBeNull());
  feed.scrollTop = 500;
  fireEvent.scroll(feed);
  expect(pane.queryByRole("button", jump)).toBeNull();
  const next = {
    ...own,
    id: "v".repeat(26),
    createAt: own.createAt + 1,
    message: "Another delivered reply",
  };
  account.readPendingPosts.mockImplementation(async ({ rootId }) =>
    rootId === parent.id ? [deliveredReply(next, "second-send")] : [],
  );
  fireEvent.focus(window);
  await pane.findByText(next.message);
  act(() =>
    account.notifyChannelHistoryChanged(
      parent.channelId,
      new AbortController().signal,
      [
        {
          ...parent,
          kind: "save",
          threadSummaryObservation: "2",
          threadSummary: {
            replyCount: 3,
            lastReplyAt: next.createAt,
            participantIds: [user],
          },
        },
      ],
    ),
  );
  expect(pane.queryByText(error)).toBeNull();
  expect(pane.queryByRole("button", jump)).toBeNull();
});

test("checking the end during a scroll does not measure the reading anchor twice", async () => {
  const { feed, sentAt } = await openLongThread("scroll");
  Object.defineProperties(feed, {
    scrollHeight: { value: 12000 },
    clientHeight: { value: 500 },
  });
  const rows = feed.querySelectorAll<HTMLElement>(
    ".thread-reply [data-post-id]",
  );
  expect(rows.length).toBeGreaterThan(60);
  for (const [index, row] of rows.entries()) {
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, index * 100 - feed.scrollTop, 400, 100),
    );
  }
  feed.scrollTop = 6020;
  fireEvent.scroll(feed);
  expect(rows[60].getBoundingClientRect).toHaveBeenCalledOnce();
  expect(sentAt).toHaveLength(0);
});
