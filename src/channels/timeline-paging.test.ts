import { expect, test } from "vitest";
import { timelinePageReach } from "./timeline-paging.ts";

test.each(["older", "newer", "up", "down"] as const)(
  "%s keeps four screens for local pages and three for remote pages",
  (side) => {
    const pane = document.createElement("section");
    const up = side === "older" || side === "up";
    const marker =
      side === "up" || side === "down"
        ? document.createElement("div")
        : undefined;
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 2200 },
    });
    pane.getBoundingClientRect = () => new DOMRect(0, 0, 500, 300);
    function reach(distance: number) {
      pane.scrollTop = up ? distance : 2000 - distance;
      if (marker)
        marker.getBoundingClientRect = () =>
          new DOMRect(
            0,
            up ? -distance * 1.5 - 20 : 300 + distance * 1.5,
            500,
            20,
          );
      return timelinePageReach(pane, side, marker);
    }
    expect(reach(801)).toBeUndefined();
    expect(reach(800)?.remote).toBe(false);
    expect(reach(601)?.remote).toBe(false);
    expect(reach(600)?.remote).toBe(true);
    expect(reach(0)?.atEdge).toBe(true);
    pane.scrollTop = up ? 1500 : 500;
    if (marker)
      marker.getBoundingClientRect = () =>
        new DOMRect(0, up ? -30 : 310, 500, 20);
    expect(timelinePageReach(pane, side, marker)).toBeUndefined();
  },
);
