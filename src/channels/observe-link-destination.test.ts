import { afterEach, expect, test, vi } from "vitest";
import { observeLinkDestination } from "./observe-link-destination.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function observe() {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const scene = document.createElement("section");
  const panes = scene.appendChild(document.createElement("div"));
  const request = new AbortController();
  const sample = vi.fn();
  const check = vi.fn();
  const close = observeLinkDestination(
    scene,
    panes,
    request.signal,
    sample,
    check,
  );
  const scroll = () => panes.dispatchEvent(new Event("scroll"));
  return { close, request, sample, check, scroll, focus };
}

test("a pending frame waits for the active window and for a covering dialog to close", () => {
  const { close, check, scroll, focus } = observe();
  const modal = document.body.appendChild(document.createElement("dialog"));
  try {
    focus.mockReturnValue(false);
    vi.advanceTimersToNextFrame();
    expect(check).not.toHaveBeenCalled();
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    modal.open = true;
    vi.advanceTimersToNextFrame();
    expect(check).not.toHaveBeenCalled();
    modal.open = false;
    modal.dispatchEvent(new Event("close"));
    scroll();
    scroll();
    vi.advanceTimersToNextFrame();
    expect(check).toHaveBeenCalledOnce();
  } finally {
    close();
    modal.remove();
  }
});

test.each(["abort", "unmount"])(
  "%s cancels the queued check and ignores further scrolls",
  (end) => {
    const { request, close, sample, check, scroll } = observe();
    try {
      expect(sample).toHaveBeenCalledOnce();
      if (end === "abort") request.abort();
      else close();
      scroll();
      vi.advanceTimersToNextFrame();
      expect(sample).toHaveBeenCalledOnce();
      expect(check).not.toHaveBeenCalled();
    } finally {
      close();
    }
  },
);
