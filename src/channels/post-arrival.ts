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

// Cards commit their folded height after the first layout pass. Keep focus
// synchronous, but measure the destination once those commits have landed.
export class PostCentering {
  private frame?: number;
  private scale = 1;
  private wheel?: AbortController;
  private gesture?: {
    start: ReturnType<typeof recordTimelineScroll>;
    wheelDelta?: number;
    onMove?: () => void;
  };

  // A diagonal gesture may scroll only a nested code block. Check the
  // feed itself at placement, independent of scroll event delivery.
  watchGesture(pane: HTMLElement, wheelDelta?: number, onMove?: () => void) {
    if (!this.pending) return;
    if (!this.gesture) {
      this.gesture = { start: recordTimelineScroll(pane), wheelDelta, onMove };
    } else if (
      this.gesture.wheelDelta !== undefined &&
      wheelDelta !== undefined
    ) {
      this.gesture.wheelDelta += wheelDelta;
    }
  }

  private readerMoved(pane: HTMLElement) {
    if (!this.gesture) return false;
    const { start, wheelDelta } = this.gesture;
    if (
      isTimelineScrollPosition(pane, start) ||
      this.isZoomRounding(pane, pane.scrollTop - start.top)
    )
      return false;
    return (
      wheelDelta === undefined ||
      matchesTimelineWheel(pane, start.top, wheelDelta)
    );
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
