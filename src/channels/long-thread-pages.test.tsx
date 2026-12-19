import { act, fireEvent, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import {
  longThreadTitle,
  openLongThread,
  pagePaths,
} from "./long-thread.test-utils.ts";
import { setTimelineScrollTop } from "./timeline-viewport.ts";

test.each(pagePaths.remote)(longThreadTitle, async (path) => {
  const {
    account,
    feed,
    layouts,
    marker,
    pane,
    release,
    rows,
    sentAt,
    beginScrolling,
  } = await openLongThread(path);
  const layoutFirst = path.startsWith("layout before");
  const queuedGap = path === "queued server page";
  const stationary = path === "stationary server page";
  const remoteUp = path.endsWith("earlier server page") || stationary;

  beginScrolling();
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
      const layout = feed.parentElement && layouts.get(feed.parentElement);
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
    if (!queuedGap) expect(pane.queryByRole("button", showMore)).toBeNull();
    await act(async () => current?.());
  }
  await waitFor(() =>
    expect(account.readThreadPage).toHaveBeenCalledTimes(before + 2),
  );
  expect(sentAt).toHaveLength(0);
});

test.each(pagePaths.reversal)(longThreadTitle, async (path) => {
  const { account, feed, marker, pane, release, rows, sentAt } =
    await openLongThread(path);
  const queuedReversal = path === "queued reversal";
  const visibleMiss = path === "visible local miss";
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
    if (queuedReversal) await pane.findByText("Pending after the saved page");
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
});

test.each(pagePaths.visibility)(longThreadTitle, async (path) => {
  const { feed, marker, pane, rows, sentAt } = await openLongThread(path);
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
});

test.each(pagePaths.continuation)(longThreadTitle, async (path) => {
  const { account, feed, marker, pane, release, rows, sentAt } =
    await openLongThread(path);
  const queued = path.startsWith("queued");
  const retrySaved = path === "local retry" || path === "queued retry";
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
});
