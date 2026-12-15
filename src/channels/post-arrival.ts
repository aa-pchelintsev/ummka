import {
  observeTimelineOffset,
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
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      if (pane.contains(row)) center();
    });
  }

  cancel() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }
}
