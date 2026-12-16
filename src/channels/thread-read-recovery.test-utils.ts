import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, type Mock, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import * as threadInbox from "./thread-inbox.ts";
import { design, team } from "./workspace-thread.test-utils.ts";

type Connection = TeamWorkspace["connection"];
type Account = {
  [K in
    | "readFollowedThreadState"
    | "readFollowedThreadTotals"
    | "readFollowedThreads"
    | "readThreadPage"]: Mock<Connection[K]>;
} & {
  markFollowedThreadRead: Mock<
    (
      team: string,
      root: string,
      through?: number,
      signal?: AbortSignal,
      sent?: () => void,
    ) => ReturnType<Connection["markFollowedThreadRead"]>
  >;
  setOnline: (online: boolean) => void;
};

export function testThreadReadRecovery(
  setup: (
    direct?: boolean,
    queued?: boolean,
  ) => {
    account: Account;
    initial: Awaited<ReturnType<Connection["readFollowedThreadState"]>>;
  },
  handleEscape: () => void,
) {
  test.each([
    "read",
    "unchanged",
    "manual",
    "new reply",
    "scrolled up",
    "lost twice",
    "background",
  ] as const)(
    "recovers a lost automatic thread receipt on reconnect: %s",
    async (scenario) => {
      const { account, initial } = setup();
      const accepted = { ...initial, lastViewedAt: 203, unreadReplies: 0 };
      const observed =
        scenario === "read"
          ? accepted
          : scenario === "manual"
            ? { ...initial, lastViewedAt: 201 }
            : scenario === "new reply"
              ? { ...initial, lastReplyAt: 250, unreadReplies: 2 }
              : initial;
      account.readFollowedThreadState.mockResolvedValue(observed);
      account.markFollowedThreadRead.mockImplementation(
        async (_team, _root, _at, _signal, sent) => {
          sent?.();
          if (
            account.markFollowedThreadRead.mock.calls.length === 1 ||
            scenario === "lost twice"
          )
            throw new TypeError("Lost response");
          return accepted;
        },
      );
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
      const pane = await screen.findByRole("complementary", { name: "Thread" });
      const check = await within(pane).findByRole("button", {
        name: "Check read status",
      });
      account.setOnline(false);
      const field = within(pane).getByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
      });
      fireEvent.change(field, { target: { value: "Draft stays" } });
      const feed = pane.querySelector<HTMLElement>(".thread-feed");
      if (!feed) throw Error("Missing thread feed");
      Object.defineProperties(feed, {
        clientHeight: { value: 300 },
        scrollHeight: { value: scenario === "scrolled up" ? 800 : 300 },
      });
      const active = vi
        .spyOn(document, "hasFocus")
        .mockReturnValue(scenario !== "background");
      account.setOnline(true);
      if (scenario === "background") {
        expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
        active.mockReturnValue(true);
        fireEvent.focus(window);
      }
      await waitFor(() =>
        expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
      );
      const retry = ["unchanged", "lost twice", "background"].includes(
        scenario,
      );
      await waitFor(() =>
        expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(
          retry ? 2 : 1,
        ),
      );
      if (retry)
        expect(account.markFollowedThreadRead.mock.calls[1][2]).toBe(203);
      if (scenario === "lost twice") {
        account.setOnline(false);
        account.setOnline(true);
        await waitFor(() =>
          expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2),
        );
        expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2);
      }
      if (["read", "unchanged", "manual", "background"].includes(scenario))
        await waitFor(() => expect(check.isConnected).toBe(false));
      expect(field.value).toBe("Draft stays");
      if (scenario === "manual") {
        expect(
          within(pane).getByRole("separator", { name: "Unread replies" }),
        ).toBeTruthy();
        fireEvent.focus(window);
        expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
      }
    },
  );

  test("same-time replies require a verified tail before recovery can write", async () => {
    const { account, initial } = setup();
    account.markFollowedThreadRead
      .mockImplementationOnce(async (_team, _root, _at, _signal, sent) => {
        sent?.();
        throw new TypeError("Lost receipt");
      })
      .mockResolvedValue({ ...initial, lastViewedAt: 203, unreadReplies: 0 });
    account.readFollowedThreadState.mockResolvedValue({
      ...initial,
      unreadReplies: 2,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const check = await screen.findByRole("button", {
      name: "Check read status",
    });
    account.setOnline(false);
    const page = await account.readThreadPage.mock.results.find(
      (_, i) => account.readThreadPage.mock.calls[i][0].direction === "down",
    )?.value;
    if (page?.kind !== "page" || page.replies.length !== 1)
      throw Error("Missing first reply");
    const extra = {
      ...page.replies[0],
      id: "z".repeat(26),
      message: "Second reply at the same time",
    };
    const feed = screen.getByRole("region", { name: "Replies" });
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pages = account.readThreadPage.mock.calls.length;
    account.readThreadPage.mockImplementationOnce(async () => {
      await pending;
      return { ...page, replies: [...page.replies, extra] };
    });
    account.setOnline(true);
    await waitFor(() =>
      expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
    );
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(account.readThreadPage.mock.calls.length).toBeGreaterThan(pages),
    );
    await act(async () => release());
    await screen.findByText(extra.message);
    Object.defineProperties(feed, {
      clientHeight: { value: 300 },
      scrollHeight: { value: 800 },
    });
    feed.scrollTop = 100;
    fireEvent.scroll(feed);
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    feed.scrollTop = 500;
    fireEvent.scroll(feed);
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2),
    );
    expect(account.markFollowedThreadRead.mock.calls[1][2]).toBe(203);
    expect(check.isConnected).toBe(false);
  });

  test("a matching read row still refreshes stale Threads totals on recovery", async () => {
    const { account, initial } = setup();
    account.markFollowedThreadRead.mockImplementationOnce(
      async (_team, _root, _at, _signal, sent) => {
        sent?.();
        throw new TypeError("Lost receipt");
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const check = await screen.findByRole("button", {
      name: "Check read status",
    });
    account.setOnline(false);
    const listed = (await account.readFollowedThreads.mock.results[0].value)
      .items[0];
    const accepted = { ...initial, lastViewedAt: 203, unreadReplies: 0 };
    account.readFollowedThreads.mockResolvedValue({
      items: [{ ...listed, ...accepted }],
      nextBefore: null,
    });
    let resolve!: () => void;
    const held = new Promise<void>((done) => {
      resolve = done;
    });
    account.readFollowedThreadState.mockImplementationOnce(async () => {
      await held;
      return accepted;
    });
    account.setOnline(true);
    await waitFor(() =>
      expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
    );
    await screen.findByRole("button", {
      name: /^Threads, unread discussions: 1/,
    });
    account.readFollowedThreadTotals.mockResolvedValue({
      total: 1,
      totalUnreadThreads: 0,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    });
    const pages = account.readFollowedThreads.mock.calls.length;
    await act(async () => resolve());
    await waitFor(() => expect(check.isConnected).toBe(false));
    await screen.findByRole("button", { name: "Threads" });
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(pages);
  });

  test.each([
    "blur",
    "scroll",
    "new boundary",
    "deleted last unread reply",
    "same-time reply",
  ] as const)("a %s before native dispatch stops recovery", async (reason) => {
    const opened = vi.spyOn(threadInbox, "openThreadInbox");
    const { account, initial } = setup();
    let release!: () => void;
    const preparing = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispatch = vi.fn();
    account.markFollowedThreadRead
      .mockImplementationOnce(async (_team, _root, _at, _signal, sent) => {
        sent?.();
        throw new TypeError("Lost receipt");
      })
      .mockImplementationOnce(async (_team, _root, _at, _signal, sent) => {
        await preparing;
        sent?.();
        dispatch();
        return { ...initial, unreadReplies: 0, lastViewedAt: 203 };
      });
    account.readFollowedThreadState.mockResolvedValue(initial);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    await screen.findByRole("button", { name: "Check read status" });
    account.setOnline(false);
    account.setOnline(true);
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2),
    );
    if (reason === "new boundary" || reason === "deleted last unread reply") {
      const updated =
        reason === "new boundary"
          ? { ...initial, lastViewedAt: 201 }
          : { ...initial, unreadReplies: 0 };
      account.readFollowedThreadState.mockResolvedValue(updated);
      const inbox = opened.mock.results.at(-1)?.value;
      if (!inbox) throw Error("Missing mounted thread inbox");
      await act(async () => {
        inbox.beginMembershipRead()(updated);
      });
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      try {
        await act(async () => release());
        await act(async () => vi.advanceTimersByTimeAsync(30000));
        expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2);
        expect(dispatch).not.toHaveBeenCalled();
        expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2);
        expect(
          screen.queryByRole("button", { name: "Check read status" }),
        ).toBeNull();
        expect(
          Boolean(screen.queryByRole("separator", { name: "Unread replies" })),
        ).toBe(reason === "new boundary");
      } finally {
        vi.useRealTimers();
      }
      return;
    }
    if (reason === "same-time reply") {
      const updated = { ...initial, unreadReplies: 2 };
      account.readFollowedThreadState.mockResolvedValue(updated);
      const inbox = opened.mock.results.at(-1)?.value;
      if (!inbox) throw Error("Missing mounted thread inbox");
      await act(async () => {
        inbox.beginMembershipRead()(updated);
      });
    } else if (reason === "blur") {
      vi.spyOn(document, "hasFocus").mockReturnValue(false);
      fireEvent.blur(window);
    } else {
      const feed = document.querySelector(".thread-feed");
      if (!feed) throw Error("Missing feed");
      Object.defineProperties(feed, {
        clientHeight: { value: 300 },
        scrollHeight: { value: 800 },
      });
      fireEvent.scroll(feed);
    }
    await act(async () => release());
    expect(dispatch).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Check read status" }),
    ).toBeTruthy();
  });

  test.each(["read", "manual"])(
    "a queued recovery rechecks a late %s before sending",
    async (reason) => {
      const { account, initial } = setup(false, true);
      account.markFollowedThreadRead.mockImplementationOnce(
        async (_team, _root, _at, _signal, sent) => {
          sent?.();
          throw new TypeError("Lost receipt");
        },
      );
      const final =
        reason === "read"
          ? { ...initial, lastViewedAt: 500, unreadReplies: 0 }
          : { ...initial, lastViewedAt: 201 };
      account.readFollowedThreadState
        .mockResolvedValueOnce(initial)
        .mockResolvedValue(final);
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
      const button = await screen.findByRole("button", {
        name: "Check read status",
      });
      account.setOnline(false);
      account.setOnline(true);
      await waitFor(() =>
        expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2),
      );
      await waitFor(() => expect(button.isConnected).toBe(false));
      expect(
        Boolean(screen.queryByRole("separator", { name: "Unread replies" })),
      ).toBe(reason === "manual");
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    },
  );

  test.each(["before", "during"])(
    "returning to the same verified end after scrolling away %s the check",
    async (timing) => {
      const { account, initial } = setup();
      let lose!: () => void;
      const pending = new Promise<void>((resolve) => {
        lose = resolve;
      });
      account.markFollowedThreadRead
        .mockImplementationOnce(async (_team, _root, _at, _signal, sent) => {
          sent?.();
          await pending;
          throw new TypeError("Lost receipt");
        })
        .mockResolvedValue({ ...initial, lastViewedAt: 203, unreadReplies: 0 });
      let observe!: () => void;
      const held = new Promise<void>((resolve) => {
        observe = resolve;
      });
      account.readFollowedThreadState
        .mockImplementationOnce(async () => {
          await held;
          return initial;
        })
        .mockResolvedValue(initial);
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
      await waitFor(() =>
        expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
      );
      const feed = screen.getByRole("region", { name: "Replies" });
      Object.defineProperties(feed, {
        clientHeight: { value: 300 },
        scrollHeight: { value: 800 },
      });
      feed.scrollTop = 500;
      fireEvent.scroll(feed);
      function scrollUp() {
        feed.scrollTop = 100;
        fireEvent.scroll(feed);
      }
      if (timing === "before") scrollUp();
      await act(async () => lose());
      const button = await screen.findByRole("button", {
        name: "Check read status",
      });
      if (timing === "before") {
        account.setOnline(false);
        account.setOnline(true);
      }
      await waitFor(() =>
        expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
      );
      if (timing === "during") scrollUp();
      await act(async () => observe());
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
      feed.scrollTop = 500;
      fireEvent.scroll(feed);
      await waitFor(() =>
        expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(2),
      );
      expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2);
      expect(button.isConnected).toBe(false);
    },
  );

  test("closing search during a check preserves the next automatic observation", async () => {
    const { account, initial } = setup();
    account.markFollowedThreadRead.mockImplementationOnce(
      async (_team, _root, _at, _signal, sent) => {
        sent?.();
        throw new TypeError("Lost receipt");
      },
    );
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    account.readFollowedThreadState
      .mockImplementationOnce(async () => {
        await held;
        throw new ResponseError(new Response(null, { status: 503 }));
      })
      .mockResolvedValue({ ...initial, lastViewedAt: 203, unreadReplies: 0 });
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const button = await screen.findByRole("button", {
      name: "Check read status",
    });
    account.setOnline(false);
    account.setOnline(true);
    await waitFor(() =>
      expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("combobox");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      handleEscape();
      await act(async () => vi.advanceTimersByTimeAsync(1600));
      expect(dialog.isConnected).toBe(false);
      expect(account.readFollowedThreadState).toHaveBeenCalledOnce();
      await act(async () => finish());
      await act(async () => vi.advanceTimersByTimeAsync(30000));
      expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2);
      expect(button.isConnected).toBe(false);
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  test("focus and reconnect respect Retry-After on an automatic status check", async () => {
    const { account, initial } = setup();
    account.markFollowedThreadRead.mockImplementationOnce(
      async (_team, _root, _at, _signal, sent) => {
        sent?.();
        throw new TypeError("Lost receipt");
      },
    );
    account.readFollowedThreadState
      .mockRejectedValueOnce(
        new ResponseError(
          new Response(null, { status: 429, headers: { "Retry-After": "30" } }),
        ),
      )
      .mockResolvedValue({ ...initial, lastViewedAt: 203, unreadReplies: 0 });
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const button = await screen.findByRole("button", {
      name: "Check read status",
    });
    account.setOnline(false);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      account.setOnline(true);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(account.readFollowedThreadState).toHaveBeenCalledOnce();
      fireEvent.blur(window);
      fireEvent.focus(window);
      fireEvent(document, new Event("visibilitychange"));
      account.setOnline(false);
      account.setOnline(true);
      await act(async () => vi.advanceTimersByTimeAsync(29998));
      expect(account.readFollowedThreadState).toHaveBeenCalledOnce();
      await act(async () => vi.advanceTimersByTimeAsync(2));
      expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2);
      expect(button.isConnected).toBe(false);
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a temporary failure without an offline event rechecks before writing", async () => {
    const { account, initial } = setup();
    account.markFollowedThreadRead.mockImplementationOnce(
      async (_team, _root, _at, _signal, sent) => {
        sent?.();
        throw new TypeError("Lost receipt");
      },
    );
    account.readFollowedThreadState
      .mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 503 })),
      )
      .mockResolvedValue({ ...initial, lastViewedAt: 203, unreadReplies: 0 });
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const button = await screen.findByRole("button", {
      name: "Check read status",
    });
    await waitFor(() => expect(button.isConnected).toBe(false), {
      timeout: 5500,
    });
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2);
  }, 8000);

  test("leaving the thread while reconnecting cancels the observation", async () => {
    const { account } = setup();
    account.markFollowedThreadRead.mockImplementationOnce(
      async (_team, _root, _at, _signal, sent) => {
        sent?.();
        throw new TypeError("Lost receipt");
      },
    );
    account.readFollowedThreadState.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const button = await screen.findByRole("button", {
      name: "Check read status",
    });
    account.setOnline(false);
    account.setOnline(true);
    await screen.findByText("Checking read status…");
    const signal = account.readFollowedThreadState.mock.lastCall?.[1];
    handleEscape();
    expect(button.isConnected).toBe(false);
    expect(signal?.aborted).toBe(true);
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
  });

  test("an unconfirmed view can be checked explicitly without another write", async () => {
    const { account, initial } = setup(true);
    let loseReceipt!: (error: unknown) => void;
    const receipt = new Promise<never>((_, reject) => {
      loseReceipt = reject;
    });
    account.markFollowedThreadRead.mockImplementation(
      (_team, _id, _timestamp, _signal, onNativeSend) => {
        onNativeSend?.();
        return receipt;
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    async function openRow() {
      const row = await screen.findByRole("button", {
        name: /Review this build/,
      });
      row.focus();
      fireEvent.click(row);
      const pane = await screen.findByRole("complementary", { name: "Thread" });
      await within(pane).findByRole("separator", { name: "Unread replies" });
      return pane;
    }
    const pane = await openRow();
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
    await act(async () => loseReceipt(new TypeError("Lost response")));
    const check = await within(pane).findByRole("button", {
      name: "Check read status",
    });
    await within(pane).findByText("Couldn’t confirm the read status");
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    expect(account.readFollowedThreadState).not.toHaveBeenCalled();
    expect(check.isConnected).toBe(true);

    handleEscape();
    expect(pane.isConnected).toBe(false);
    const reopened = await openRow();
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    expect(account.readFollowedThreadState).not.toHaveBeenCalled();
    expect(account.readThreadPage).toHaveBeenCalledTimes(3);
    expect(account.readThreadPage.mock.lastCall?.[0]).toMatchObject({
      direction: "down",
      cursor: undefined,
    });

    const button = await within(reopened).findByRole("button", {
      name: "Check read status",
    });
    const draft = await within(reopened).findByRole<HTMLTextAreaElement>(
      "textbox",
      { name: "Reply in thread…" },
    );
    fireEvent.change(draft, { target: { value: "Draft stays" } });
    const event = userEvent.setup();
    let reject!: (error: unknown) => void;
    const first = new Promise<never>((_, fail) => {
      reject = fail;
    });
    const countsAtCheck = account.readFollowedThreadTotals.mock.calls.length;
    const listAtCheck = account.readFollowedThreads.mock.calls.length;
    account.readFollowedThreadState.mockImplementationOnce(async () => first);
    button.focus();
    await event.keyboard("{Enter}");
    await within(reopened).findByText("Checking read status…");
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(account.readFollowedThreadState.mock.calls).toEqual([
      [
        { teamId: team.id, channelId: design, rootId: initial.id },
        expect.any(AbortSignal),
      ],
    ]);
    // A 404 can mean the followed membership disappeared while the post is still readable.
    await act(async () =>
      reject(
        new ResponseError(
          new Response(null, { status: 404 }),
          "Missing membership",
        ),
      ),
    );
    await within(reopened).findByText("Couldn’t confirm the read status");
    expect(button.getAttribute("aria-busy")).toBe("false");
    expect(document.activeElement).toBe(button);
    expect(
      within(reopened).getByRole("separator", { name: "Unread replies" }),
    ).toBeTruthy();
    expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(
      countsAtCheck,
    );
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(listAtCheck);

    const observed = {
      id: initial.id,
      lastViewedAt: 220,
      unreadReplies: 0,
      unreadMentions: 0,
      following: true as const,
    };
    const listed = (await account.readFollowedThreads.mock.results[0].value)
      .items[0];
    account.readFollowedThreads.mockResolvedValue({
      items: [{ ...listed, ...observed }],
      nextBefore: null,
    });
    account.readFollowedThreadTotals.mockResolvedValue({
      total: 1,
      totalUnreadThreads: 0,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    });
    account.readFollowedThreadState.mockResolvedValue(observed);
    await event.keyboard("{Enter}");
    await waitFor(() => expect(button.isConnected).toBe(false));
    expect(
      within(reopened).queryByRole("separator", { name: "Unread replies" }),
    ).toBeNull();
    expect(document.activeElement).toBe(
      within(reopened).getByRole("heading", { name: "Thread" }),
    );
    expect(draft.value).toBe("Draft stays");
    expect(account.readFollowedThreadTotals).toHaveBeenCalledTimes(
      countsAtCheck + 1,
    );
    expect(account.readFollowedThreads).toHaveBeenCalledTimes(listAtCheck);

    expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2);
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
  });

  test("a forbidden read check revokes the thread and restores heading focus", async () => {
    const { account } = setup(true);
    account.markFollowedThreadRead.mockImplementationOnce(
      async (_team, _id, _timestamp, _signal, sent) => {
        sent?.();
        throw new TypeError("Lost response");
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    await screen.findByRole("button", { name: "Check read status" });
    handleEscape();
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const openedRead = await screen.findByRole("complementary", {
      name: "Thread",
    });
    const event = userEvent.setup();
    account.readFollowedThreadState.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 }), "Forbidden"),
    );
    const revoked = await within(openedRead).findByRole("button", {
      name: "Check read status",
    });
    revoked.focus();
    await event.keyboard("{Enter}");
    await within(openedRead).findByText(
      "You don’t have access to this discussion",
    );
    expect(within(openedRead).queryByRole("textbox")).toBeNull();
    expect(within(openedRead).queryByText("Unread proof")).toBeNull();
    expect(document.activeElement).toBe(
      within(openedRead).getByRole("heading", { name: "Thread" }),
    );
    expect(account.readFollowedThreadState).toHaveBeenCalledTimes(1);
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
  });
}
