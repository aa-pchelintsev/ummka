import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import "../empty-link-inbox.test-utils.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { outgoingRowState } from "../mattermost/outgoing-row-state.ts";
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
import { setTimelineScrollTop } from "./timeline-viewport.ts";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));
vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("../mattermost/native-rest.ts", () => ({
  openAccountRestConnection: vi.fn(),
}));
const foreign = "f".repeat(26);

test.each([
  "scroll",
  "reversed local read",
  "queued reversal",
  "left local margin",
  "reversed local miss",
  "visible local miss",
  "earlier server page",
  "layout before earlier server page",
  "layout before later server page",
  "stationary server page",
  "later server page",
  "queued server page",
  "local retry",
  "queued retry",
  "queued continuation",
  "queued observer",
  "queued preparation",
  "one hidden reply",
  "all replies visible",
  "failed older page",
  "jump",
  "lost jump",
  "lost jump with another reply",
  "typing",
  "stale end",
  "both stale",
  "mounted stale end",
  "deleted last reply",
  "two deletions",
  "restricted slice",
  "repeat after error",
  "newer root",
  "empty destination",
  "restricted edge",
  "own last reply",
  "offline gap",
  "delayed opening",
] as const)(
  "a long thread confirms the last reply in the same visit after %s",
  async (path) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const layoutFirst = path.startsWith("layout before");
    const layouts = new Map<Element, () => void>();
    if (layoutFirst)
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(private callback: ResizeObserverCallback) {}
          observe(node: Element) {
            layouts.set(node, () =>
              this.callback([], this as unknown as ResizeObserver),
            );
          }
          unobserve(node: Element) {
            layouts.delete(node);
          }
          disconnect() {}
        },
      );
    const queuedGap = path === "queued server page";
    const queuedReversal = path === "queued reversal";
    const markers = new Map<Element, (visible?: boolean) => void>();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(
          private callback: IntersectionObserverCallback,
          private options?: IntersectionObserverInit,
        ) {}
        observe(target: Element) {
          const side = target.getAttribute("data-thread-edge");
          if (side) {
            expect(this.options?.rootMargin ?? "0px").toBe("0px");
            vi.spyOn(target, "getBoundingClientRect").mockImplementation(() => {
              const pane = target.closest(".thread-feed");
              if (!pane) return new DOMRect();
              const y =
                side === "up"
                  ? 0
                  : pane.scrollHeight -
                    (queuedReversal ? 4000 : queuedGap ? 1800 : 0);
              return new DOMRect(0, y - pane.scrollTop, 400, 0);
            });
          }
          markers.set(target, (isIntersecting = true) =>
            this.callback(
              [{ target, isIntersecting } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            ),
          );
        }
        disconnect() {}
        unobserve() {}
      },
    );
    const { account } = fixture();
    const rows = Array.from({ length: 554 }, (_, i) => ({
      ...reply,
      id: (i + 1).toString(36).padStart(26, "0"),
      channelId: parent.channelId,
      rootId: parent.id,
      createAt: 200 + i,
      updateAt: 200 + i,
      userId: foreign,
      message: `Reply number ${i + 1}`,
      messageSource: null,
    }));
    const withSummary = (replyCount: number, lastReplyAt: number) => ({
      ...parent,
      threadSummary: { replyCount, lastReplyAt, participantIds: [] },
    });
    const previousEnd = rows[553];
    const restricted = path === "restricted slice";
    const two = path === "two deletions";
    const shortened = two || path === "deleted last reply";
    if (two) rows.pop();
    const membershipEnd = rows[rows.length - 1];
    if (shortened) rows.pop();
    const last = rows[rows.length - 1];
    if (path === "own last reply") last.userId = user;
    const offline = path === "offline gap";
    const cold = path === "delayed opening";
    const mounted = path === "mounted stale end";
    const both = mounted || path === "both stale";
    const stale =
      both || shortened || path === "stale end" || path === "newer root";
    const item = {
      id: parent.id,
      post: parent,
      participantIds: [],
      unreadMentions: 0,
      isUrgent: false,
      following: true,
      replyCount: both ? 450 : 554,
      lastReplyAt:
        both || path === "newer root"
          ? rows[449].createAt
          : membershipEnd.createAt,
      lastViewedAt: rows[cold ? 552 : 368].createAt,
      unreadReplies: cold ? 1 : both ? 81 : 185,
    };
    account.readFollowedThreads.mockResolvedValue({
      items: [item],
      nextBefore: null,
    });
    account.readFollowedThreadState.mockResolvedValue({
      ...item,
      following: true,
    });
    const sentAt: number[] = [];
    account.markFollowedThreadRead.mockImplementation(
      async (_team, _id, at, signal, sent, check) => {
        const prior = signal && (await check?.(signal, false));
        if (prior) return prior;
        const through = (typeof at === "function" ? at() : at) ?? Date.now();
        sentAt.push(through);
        sent?.();
        if (path.startsWith("lost jump") && sentAt.length === 1) {
          if (path === "lost jump with another reply")
            account.readFollowedThreadState.mockResolvedValue({
              ...item,
              following: true,
              unreadReplies: item.unreadReplies + 1,
            });
          throw new TypeError("Lost receipt");
        }
        return { ...item, lastViewedAt: through, unreadReplies: 0 };
      },
    );
    const edge = ({ id, createAt }: LocalPost) => ({
      kind: "local" as const,
      cursor: { id, createAt },
    });
    let saved = !cold;
    let newest = false;
    let release!: () => void;
    const terminal = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = path.startsWith("queued");
    const visibleMiss = path === "visible local miss";
    const reversed =
      visibleMiss ||
      queuedReversal ||
      path === "reversed local read" ||
      path === "left local margin" ||
      path === "reversed local miss";
    const stationary = path === "stationary server page";
    const remoteUp = path.endsWith("earlier server page") || stationary;
    const remoteDown = path.endsWith("later server page") || queuedGap;
    let moved = false;
    let scrolling = false;
    if (queued) {
      Object.assign(account, {
        getOutgoingPostState: (post: Parameters<typeof outgoingRowState>[0]) =>
          outgoingRowState(post, undefined, true),
      });
      account.readPendingPosts.mockImplementation(async ({ rootId }) =>
        rootId === parent.id
          ? [
              {
                pendingId: "queued-reply",
                channelId: parent.channelId,
                rootId,
                sequence: 1,
                createdAt: last.createAt + 100,
                previousLogin: false,
                attempt: 1,
                refusal: null,
                confirmedPostId: null,
                files: [],
                message: "Pending after the saved page",
              },
            ]
          : [],
      );
    }
    const retrySaved = path === "local retry" || path === "queued retry";
    let savedFailures = retrySaved ? 2 : 0;
    account.readThreadWindow.mockImplementation(async ({ position, limit }) => {
      if (
        position.kind === "after" &&
        (reversed || path === "queued preparation")
      )
        await terminal;
      if (
        position.kind === "after" &&
        (visibleMiss || path === "reversed local miss")
      )
        return { kind: "missing" };
      if (position.kind === "after" && savedFailures > 0) {
        savedFailures--;
        throw Error("Local page failed");
      }
      if (!saved) return { kind: "missing" };
      if (restricted && !newest) {
        return {
          kind: "ready",
          root: parent,
          replies: [],
          up: { kind: "restricted" },
          down: { kind: "restricted" },
        };
      }
      if (position.kind === "latest" && path === "empty destination") {
        return {
          kind: "ready",
          root: parent,
          replies: [],
          up: { kind: "end" },
          down: { kind: "end" },
        };
      }
      if (
        (position.kind === "latest" && stale) ||
        (mounted && position.kind === "after")
      ) {
        return {
          kind: "ready",
          root: both
            ? withSummary(450, rows[449].createAt)
            : path === "newer root"
              ? withSummary(554, last.createAt)
              : parent,
          replies: rows.slice(
            position.kind === "after"
              ? position.cursor.createAt - 199
              : 450 - limit,
            450,
          ),
          up: edge(rows[450 - limit]),
          down: { kind: "end" },
        };
      }
      if (path === "failed older page" && position.kind === "before")
        throw Error("Older page failed");
      if (offline && position.kind === "latest" && !position.includeOpen)
        return { kind: "missing" };
      const start =
        position.kind === "after"
          ? position.cursor.createAt - 199
          : position.kind === "latest" ||
              newest ||
              cold ||
              (position.kind === "around" && position.postId === last.id)
            ? rows.length - limit
            : moved
              ? remoteUp
                ? 249
                : 369
              : 309;
      const replies = rows.slice(start, start + limit);
      return {
        kind: "ready",
        root:
          two && !newest
            ? withSummary(554, previousEnd.createAt)
            : shortened && newest
              ? withSummary(rows.length, last.createAt)
              : parent,
        replies,
        up: remoteUp
          ? { ...edge(replies[0]), kind: "remote" }
          : edge(replies[0]),
        down:
          replies.at(-1) === last && !offline
            ? { kind: "end" }
            : path === "restricted edge"
              ? { kind: "restricted" }
              : offline || remoteDown
                ? {
                    kind: "remote",
                    cursor: edge(replies[replies.length - 1]).cursor,
                  }
                : edge(replies[replies.length - 1]),
      };
    });
    let failOnce = path === "repeat after error";
    account.readThreadPage.mockImplementation(
      async ({ direction, cursor, fromCreateAt }) => {
        const after = direction === "down";
        const from = cursor?.createAt ?? fromCreateAt ?? 0;
        if (scrolling && cursor) {
          await terminal;
          moved = true;
        }
        newest = !after && from === 0;
        const available = after
          ? rows.filter((r) => r.createAt > from)
          : rows.filter((r) => newest || r.createAt < from).reverse();
        const page =
          newest && path === "empty destination" ? [] : available.slice(0, 60);
        if (page.includes(last) && failOnce) {
          failOnce = false;
          throw Error("Verification failed");
        }
        if (page.includes(last)) await terminal;
        saved = true;
        return {
          kind: "page",
          root: {
            ...parent,
            rootId: "",
            messageSource: undefined,
            isFollowing: true,
            ...(shortened &&
              newest && {
                replyCount: rows.length,
                lastReplyAt: last.createAt,
              }),
          },
          replies: page.map((row) => ({ ...row, messageSource: undefined })),
          next:
            page.length && available.length > 60 ? edge(page[59]).cursor : null,
        };
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Published root/ }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const feed = await pane.findByRole("region", { name: "Replies" });
    vi.spyOn(feed, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 400, feed.clientHeight),
    );
    const marker = (side: string) =>
      markers.get(
        feed.querySelector(`[data-thread-edge="${side}"]`) as Element,
      );
    if (cold) {
      await pane.findByText(last.message);
      expect(marker("up")).toBeUndefined();
      expect(
        pane.queryByRole("separator", { name: "Unread replies" }),
      ).toBeNull();
    } else {
      if (!restricted)
        await pane.findByRole("separator", { name: "Unread replies" });
      await waitFor(() =>
        expect(
          account.readThreadWindow.mock.calls.some(
            ([q]) =>
              q.position.kind === "aroundCursor" ||
              (restricted && q.position.kind === "around"),
          ),
        ).toBe(true),
      );
      expect(pane.queryByText(last.message)).toBeNull();
      if (path === "scroll") {
        expect(feed.querySelector(".thread-root, .thread-count")).toBeNull();
        for (const side of ["up", "down"])
          expect(
            feed.querySelector(`[data-thread-edge="${side}"]`)?.textContent,
          ).toBe("");
      }
      if (remoteUp || remoteDown) {
        scrolling = true;
        const direction = remoteUp ? "up" : "down";
        const key = remoteUp ? 309 : 428;
        const before = account.readThreadPage.mock.calls.length;
        Object.defineProperties(feed, {
          scrollHeight: { get: () => (stationary ? 2700 : 8000) },
          clientHeight: { get: () => (stationary ? 2700 : 500) },
        });
        expect(feed.querySelector(".thread-root, .thread-count")).toBeNull();
        if (remoteUp && !stationary) {
          feed.scrollTop = 3000;
          fireEvent.scroll(feed);
        }
        if (queuedGap) {
          await pane.findByText("Pending after the saved page");
          // The marker at 6200 is 1501 px below the viewport, then 1500 px.
          feed.scrollTop = 4199;
          fireEvent.scroll(feed);
          await act(async () => {});
          expect(account.readThreadPage).toHaveBeenCalledTimes(before);
        }
        if (stationary) await act(async () => marker("up")?.());
        else {
          const near = remoteUp ? 950 : queuedGap ? 4200 : 6550;
          if (layoutFirst) {
            const layout =
              feed.parentElement && layouts.get(feed.parentElement);
            if (!layout) throw Error("Missing feed resize observer");
            // Programmatic anchor restoration at the same distance is silent.
            setTimelineScrollTop(feed, near);
            await act(async () => layout());
            fireEvent.scroll(feed);
            await act(async () => {});
            expect(account.readThreadPage).toHaveBeenCalledTimes(before);
            setTimelineScrollTop(feed, 3000);
            feed.scrollTop = near;
            await act(async () => layout());
            expect(feed.scrollTop).toBe(near);
            expect(account.readThreadPage).toHaveBeenCalledTimes(before);
          } else feed.scrollTop = near;
          fireEvent.scroll(feed);
        }
        await waitFor(() =>
          expect(account.readThreadPage).toHaveBeenCalledTimes(before + 1),
        );
        expect(account.readThreadPage.mock.calls[before][0]).toMatchObject({
          direction,
          cursor: { id: rows[key].id },
        });
        expect(
          feed.querySelector(`[data-thread-edge="${direction}"][data-loading]`),
        ).toBeTruthy();
        if (!stationary) {
          feed.scrollTop = remoteUp ? 0 : queuedGap ? 5700 : 7500;
          fireEvent.scroll(feed);
        }
        await act(async () => release());
        await pane.findByText(rows[remoteUp ? 249 : 488].message);
        expect(pane.getByText(rows[key].message)).toBeTruthy();
        // Re-observing the replacement marker while it is still visible
        // does not mean the reader has reached it a second time.
        const current = marker(direction);
        expect(current).toBeDefined();
        await act(async () => current?.());
        expect(account.readThreadPage).toHaveBeenCalledTimes(before + 1);
        const showMore = { name: /Show replies/ };
        if (stationary) {
          fireEvent.click(pane.getByRole("button", showMore));
        } else {
          await act(async () => current?.(false));
          if (!queuedGap)
            expect(pane.queryByRole("button", showMore)).toBeNull();
          await act(async () => current?.());
        }
        await waitFor(() =>
          expect(account.readThreadPage).toHaveBeenCalledTimes(before + 2),
        );
        expect(sentAt).toHaveLength(0);
        return;
      }
      if (reversed) {
        const requests = account.readThreadPage.mock.calls.length;
        Object.defineProperties(feed, {
          scrollHeight: { get: () => 8000 },
          clientHeight: { get: () => 500 },
        });
        // The rows would still fit. Recheck the distance even if the
        // observer started the read at the physical boundary.
        if (visibleMiss || path === "left local margin") {
          feed.scrollTop = 7500;
          await act(async () => marker("down")?.());
        } else {
          // A tall pending send puts the lower marker at content offset 4000.
          // It stays near after reversing into the upper half of the feed.
          if (queuedReversal)
            await pane.findByText("Pending after the saved page");
          feed.scrollTop = queuedReversal ? 3900 : 7000;
          fireEvent.scroll(feed);
        }
        await waitFor(() =>
          expect(
            account.readThreadWindow.mock.calls.some(
              ([query]) => query.position.kind === "after",
            ),
          ).toBe(true),
        );
        if (visibleMiss) {
          await act(async () => release());
          await act(async () => marker("down")?.());
          expect(account.readThreadPage).toHaveBeenCalledTimes(requests);
          fireEvent.click(pane.getByRole("button", { name: /Show replies/ }));
          await waitFor(() =>
            expect(account.readThreadPage).toHaveBeenCalledTimes(requests + 1),
          );
          return;
        }
        feed.scrollTop = path === "left local margin" ? 4500 : 3000;
        fireEvent.scroll(feed);
        await act(async () => release());
        expect(account.readThreadPage).toHaveBeenCalledTimes(requests);
        if (path === "reversed local miss")
          expect(
            feed.querySelector('[data-thread-edge="down"]')?.textContent,
          ).toMatch(/later replies/i);
        expect(pane.queryByText(rows[429].message)).toBeNull();
        expect(pane.getByText(rows[309].message)).toBeTruthy();
        expect(sentAt).toHaveLength(0);
        return;
      }
      if (path === "one hidden reply" || path === "all replies visible") {
        const down = marker("down");
        if (!down) throw Error("Missing lower edge");
        Object.defineProperty(feed, "clientHeight", { get: () => 2400 });
        for (const [index, node] of feed
          .querySelectorAll(".thread-reply")
          .entries()) {
          vi.spyOn(node, "getBoundingClientRect").mockReturnValue(
            new DOMRect(
              0,
              (index - (path === "one hidden reply" ? 1 : 0)) * 20,
              400,
              20,
            ),
          );
        }
        await act(async () => down());
        for (const i of [309, 310, 429, 548])
          expect(pane.getByText(rows[i].message)).toBeTruthy();
        expect(feed.querySelectorAll(".thread-reply")).toHaveLength(240);
        expect(sentAt).toHaveLength(0);
        return;
      }
      if (queued || retrySaved) {
        if (queued) await pane.findByText("Pending after the saved page");
        const down = marker("down");
        if (!down) throw Error("Missing lower edge");
        const retry = () =>
          pane.getByRole("button", {
            name: /Couldn’t load .*replies.*Try again/,
          });
        const kept = pane.getByText(rows[369].message).closest(".thread-reply");
        if (!kept) throw Error("Missing retained reply");
        vi.spyOn(kept, "getBoundingClientRect").mockReturnValue(
          new DOMRect(0, 0, 400, 20),
        );
        if (path === "queued preparation") {
          Object.defineProperties(feed, {
            scrollHeight: { get: () => 8000 },
            clientHeight: { get: () => 500 },
          });
          feed.scrollTop = 5000;
          fireEvent.scroll(feed);
          expect(
            account.readThreadWindow.mock.calls.some(
              ([q]) => q.position.kind === "after" && q.limit === 120,
            ),
          ).toBe(true);
          expect(pane.queryByText(rows[429].message)).toBeNull();
          feed.scrollTop = 7500;
          await act(async () => down());
          expect(
            feed.querySelector('[data-thread-edge="down"][data-loading]'),
          ).toBeNull();
          expect(pane.queryByText(/Loading replies/)).toBeNull();
          expect(
            pane
              .getByRole("button", { name: /Show replies/ })
              .getAttribute("aria-disabled"),
          ).toBe("true");
          await act(async () => release());
          expect(pane.getByText(rows[548].message)).toBeTruthy();
          return;
        }
        if (path === "queued continuation") {
          await act(async () => {
            fireEvent.click(pane.getByRole("button", { name: /Show replies/ }));
          });
        } else {
          await act(async () => down());
        }
        if (retrySaved) {
          retry().focus();
          await act(async () => {
            fireEvent.click(retry());
          });
          expect(document.activeElement).toBe(retry());
          await act(async () => {
            fireEvent.click(retry());
          });
        }
        expect(pane.getByText(rows[368].message)).toBeTruthy();
        expect(pane.queryByText(rows[367].message)).toBeNull();
        if (path !== "queued observer")
          expect(document.activeElement).toBe(
            pane.getByText(rows[429].message).closest("[data-post-id]"),
          );
        expect(sentAt).toHaveLength(0);
        return;
      }
      if (offline) {
        const network = vi
          .spyOn(navigator, "onLine", "get")
          .mockReturnValue(false);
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
        return;
      }
      const button = pane.getByRole("button", { name: "Jump to latest reply" });
      const scroll =
        path === "scroll" ||
        path === "failed older page" ||
        path === "repeat after error";
      if (!scroll) {
        if (mounted) {
          Object.defineProperties(feed, {
            scrollHeight: {
              get: () =>
                feed.querySelector(`[data-post-id="${rows[449].id}"]`)
                  ? 1200
                  : 600,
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
          expect(account.readThreadPage).toHaveBeenCalledTimes(
            openingPages + 1,
          ),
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
        expect(document.activeElement).toBe(
          path === "typing" ? composer : feed,
        );
      } else {
        fireEvent.wheel(feed, { deltaY: 400 });
        const forwardReads = () =>
          account.readThreadWindow.mock.calls.filter(
            ([query]) => query.position.kind === "after",
          );
        if (path === "scroll") {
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
          const firstKept = pane
            .getByText(rows[369].message)
            .closest(".thread-reply");
          if (!firstKept) throw Error("Missing first page");
          const bounds = vi
            .spyOn(firstKept, "getBoundingClientRect")
            .mockImplementation(
              () => new DOMRect(0, 6950 - feed.scrollTop, 400, 20),
            );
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
        for (let i = path === "scroll" ? 1 : 0; i < 2; i++) {
          const next = marker("down");
          if (!next) throw Error("Missing lower edge");
          await act(async () => next());
        }
        await pane.findByText(last.message);
        if (path === "scroll")
          feed.scrollTop = feed.scrollHeight - feed.clientHeight;
        fireEvent.scroll(feed);
      }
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
    }
    if (path.startsWith("lost jump")) {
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
      return;
    }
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
  },
);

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
