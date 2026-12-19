import { expect, onTestFinished, test, vi } from "vitest";
import {
  visibleReactionPostIds,
  watchReactionViewport,
} from "./reaction-viewport.ts";

function feed(...ids: string[]) {
  const pane = document.createElement("div");
  Object.defineProperty(pane, "clientHeight", {
    value: 100,
    configurable: true,
  });
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 320, 100);
  for (const [index, id] of ids.entries()) {
    const row = document.createElement("div");
    row.dataset.postId = id;
    row.getBoundingClientRect = () => new DOMRect(0, index * 40, 320, 40);
    pane.append(row);
  }
  return pane;
}

test("measures each open feed once and keeps only visible published posts", () => {
  const channel = feed("root", "draft", "next", "below");
  channel.children[1].setAttribute("data-outgoing", "");
  const thread = feed("root", "reply");
  const reads = [channel, thread].map((pane) =>
    vi.spyOn(pane.children[0], "getBoundingClientRect"),
  );
  expect(visibleReactionPostIds(channel, thread)).toEqual(
    new Set(["root", "next", "reply"]),
  );
  for (const read of reads) expect(read).toHaveBeenCalledTimes(1);
  Object.defineProperty(channel, "clientHeight", { value: 0 });
  expect(visibleReactionPostIds(channel, thread)).toEqual(
    new Set(["root", "reply"]),
  );
  expect(reads[0]).toHaveBeenCalledTimes(1);
});

test("coalesces both feeds per frame, refreshes on re-entry and stops with the visit", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const host = document.createElement("div");
  const channel = feed();
  const thread = feed();
  thread.className = "thread-feed";
  host.append(channel, thread);
  let ids = ["root"];
  const visible = vi.fn(() => new Set(ids));
  const refresh = vi.fn();
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((_listener: () => void) => unsubscribe);
  const watcher = watchReactionViewport({
    host,
    timeline: { current: channel },
    reader: { subscribe },
    visible,
    refresh,
  });
  vi.advanceTimersToNextFrame();
  expect(refresh).toHaveBeenCalledWith(["root"]);
  ids = ["root", "reply"];
  channel.dispatchEvent(new Event("scroll"));
  thread.dispatchEvent(new Event("scroll"));
  subscribe.mock.calls[0][0]();
  vi.advanceTimersToNextFrame();
  expect(visible).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenLastCalledWith(["reply"]);
  ids = ["reply"];
  channel.dispatchEvent(new Event("scroll"));
  vi.advanceTimersToNextFrame();
  expect(refresh).toHaveBeenCalledTimes(2);
  ids = ["root", "reply"];
  thread.dispatchEvent(new Event("scroll"));
  vi.advanceTimersToNextFrame();
  expect(refresh).toHaveBeenLastCalledWith(["root"]);
  window.dispatchEvent(new Event("online"));
  vi.advanceTimersToNextFrame();
  expect(refresh).toHaveBeenLastCalledWith(ids);
  watcher.check(true);
  watcher.stop();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  visible.mockClear();
  thread.dispatchEvent(new Event("scroll"));
  window.dispatchEvent(new Event("online"));
  vi.advanceTimersToNextFrame();
  expect(visible).not.toHaveBeenCalled();
});
