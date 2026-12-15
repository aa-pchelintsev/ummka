import type { MixedAxisInput } from "./timeline-scroll-input.ts";
import {
  isTimelineScrollPosition,
  matchesTimelineWheel,
  observeTimelineOffset,
  recordTimelineScroll,
  scrollRangeRounding,
  timelinePixelScale,
} from "./timeline-viewport.ts";

export function showPostArrival(row: HTMLElement) {
  const reducedMotion = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  row.setAttribute("data-post-arrival", "");
  const clear = () => {
    window.clearTimeout(timer);
    row.removeAttribute("data-post-arrival");
  };
  const timer = window.setTimeout(clear, reducedMotion ? 4000 : 1900);
  return clear;
}

function nestedScroller(pane: HTMLElement, target: EventTarget) {
  let item = target instanceof Element ? target : null;
  while (item && item !== pane) {
    if (item.scrollWidth > item.clientWidth)
      return { item, left: item.scrollLeft };
    item = item.parentElement;
  }
}

// Cards commit their folded height after the first layout pass. Keep focus
// synchronous, but measure the destination once those commits have landed.
export class PostCentering {
  private frame?: number;
  private scale = 1;
  private wheel?: AbortController;
  private gesture?: {
    start: ReturnType<typeof recordTimelineScroll>;
    nested: ReturnType<typeof nestedScroller>;
    delta: number;
    pixelWheel: boolean;
    onMove?: () => void;
  };

  watchGesture(pane: HTMLElement, input: MixedAxisInput, onMove?: () => void) {
    if (!this.pending) return;
    if (!this.gesture) {
      this.gesture = {
        start: recordTimelineScroll(pane),
        nested: nestedScroller(pane, input.target),
        delta: input.delta,
        pixelWheel: input.pixelWheel,
        onMove,
      };
    } else if (this.gesture.pixelWheel && input.pixelWheel) {
      this.gesture.delta += input.delta;
    }
  }

  private readerMoved(pane: HTMLElement) {
    if (!this.gesture) return false;
    const { start, nested, delta, pixelWheel } = this.gesture;
    // The browser can reveal focus after a nested block has consumed
    // the gesture. Even an equal vertical displacement can be unrelated.
    if (nested && nested.item.scrollLeft !== nested.left) return false;
    const movement = pane.scrollTop - start.top;
    if (
      movement * delta <= 0 ||
      isTimelineScrollPosition(pane, start) ||
      this.isZoomRounding(pane, movement)
    )
      return false;
    return !pixelWheel || matchesTimelineWheel(pane, start.top, delta);
  }

  // A zoom between scheduling and paint can snap the same offset to the
  // new device pixel grid. At unchanged scale even a small drag is input.
  isZoomRounding(pane: HTMLElement, movement: number) {
    const scale = timelinePixelScale(pane);
    return (
      scale !== this.scale && Math.abs(movement) <= scrollRangeRounding(pane)
    );
  }

  get pending() {
    return this.frame !== undefined;
  }

  schedule(pane: HTMLElement, row: HTMLElement, center: () => void) {
    this.cancel();
    // A zoom or previous route can still have an undelivered scroll event.
    observeTimelineOffset(pane);
    this.scale = timelinePixelScale(pane);
    // React delegates wheels passively. For this single frame, sample
    // before native scrolling so a queued focus reveal has its own offset.
    // Leave the browser's default action intact.
    this.wheel = new AbortController();
    pane.addEventListener(
      "wheel",
      (event) => {
        if (
          event.cancelable &&
          event.deltaY &&
          Math.abs(event.deltaX) >= Math.abs(event.deltaY)
        )
          observeTimelineOffset(pane);
      },
      { capture: true, passive: false, signal: this.wheel.signal },
    );
    const focused = pane.ownerDocument.activeElement;
    const ownsFocus =
      focused === row || focused === row.closest("article[data-post-id]");
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      const moved = this.readerMoved(pane);
      const onMove = this.gesture?.onMove;
      this.cancel();
      // Following an inline link can move focus before placement. Keep
      // that source in view. A reply's channel context never took focus.
      if (ownsFocus && pane.ownerDocument.activeElement !== focused) return;
      if (!pane.contains(row)) return;
      if (moved) onMove?.();
      else center();
    });
  }

  cancel() {
    this.wheel?.abort();
    this.wheel = undefined;
    this.gesture = undefined;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }
}
