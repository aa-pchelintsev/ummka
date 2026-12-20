import { afterEach, expect, test, vi } from "vitest";
import { unreadViewportPosition } from "./live-unread.ts";
import * as scrollRange from "./timeline-scroll-range.ts";
import {
  appendedMessagePosition,
  isWithinFollowDistance,
  measureTimeline,
  positionTimelineTarget,
} from "./timeline-viewport.ts";

const platform = vi.hoisted(() => ({ isAndroid: false, isMobile: false }));
vi.mock("../build-platform.ts", () => platform);
afterEach(() => {
  platform.isMobile = false;
  platform.isAndroid = false;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function viewport(distance: number, zoom = 1) {
  const pane = document.createElement("section");
  Object.defineProperties(pane, {
    scrollHeight: { value: 1280 },
    clientHeight: { value: 320 },
    currentCSSZoom: { value: zoom },
  });
  pane.scrollTop = 960 - distance;
  pane.setAttribute("data-reading-end", "");
  return pane;
}

test.each([1, 1.25, 4])(
  "centers a tall reply and offsets unread dividers at zoom %s",
  (zoom) => {
    const pane = viewport(760, zoom);
    const row = document.createElement("article");
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 40, 300, 320 * zoom),
    );
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(
      () =>
        new DOMRect(0, 40 + (500 - pane.scrollTop + 3) * zoom, 300, 420 * zoom),
    );
    positionTimelineTarget(pane, row, "center", 3);
    expect(pane.scrollTop).toBeCloseTo(550);
    for (const inset of [64, 95]) {
      positionTimelineTarget(pane, row, inset, 3);
      expect(pane.scrollTop).toBeCloseTo(500 - inset);
    }
  },
);

test.each([0, 6, 9, 10, 20, 80])(
  "desktop follow and read at %i CSS pixels",
  (distance) => {
    const pane = viewport(distance);
    expect(isWithinFollowDistance(pane)).toBe(distance <= 10);
    expect(measureTimeline(pane, true).atBottom).toBe(distance <= 2);
    expect(measureTimeline(pane).atBottom).toBe(distance <= 2);
    expect(unreadViewportPosition(pane, "channel")).toBe(
      distance <= 2 ? "following" : "away",
    );
    expect(unreadViewportPosition(pane, "thread")).toBe(
      distance < 8 ? "following" : "away",
    );
  },
);

test.each([1, 2.625, 3])(
  "Android compares physical pixels at density %i",
  (density) => {
    platform.isAndroid = platform.isMobile = true;
    vi.stubGlobal("devicePixelRatio", density);
    for (const zoom of [1, 1.25]) {
      expect(isWithinFollowDistance(viewport(59 / density / zoom, zoom))).toBe(
        true,
      );
      expect(isWithinFollowDistance(viewport(61 / density / zoom, zoom))).toBe(
        false,
      );
    }
  },
);

test("iOS compares points independently of the Retina scale", () => {
  platform.isMobile = true;
  vi.stubGlobal("devicePixelRatio", 3);
  expect(isWithinFollowDistance(viewport(60))).toBe(true);
  expect(isWithinFollowDistance(viewport(61))).toBe(false);
});

test("only an appended tail can use the visual tolerance", () => {
  const pane = viewport(9);
  const a = { id: "a", createAt: 1 },
    b = { id: "b", createAt: 2 },
    c = { id: "c", createAt: 1 };
  expect(appendedMessagePosition(pane, [a], [a, b])).toBe("end");
  expect(appendedMessagePosition(viewport(80), [a], [a, b])).toBe("anchor");
  const pending = { id: "local", outgoing: {}, createAt: 3 };
  expect(appendedMessagePosition(pane, [a, pending], [a, b, pending])).toBe(
    "end",
  );
  const confirmed = { id: "server", localId: "local", createAt: 3 };
  expect(
    appendedMessagePosition(pane, [a, pending], [a, confirmed]),
  ).toBeUndefined();
  expect(appendedMessagePosition(pane, [a, pending], [a, b, confirmed])).toBe(
    "end",
  );
  for (const [before, after] of [
    [[a], [a]],
    [[a, b], [a]],
    [[b], [a, b]],
    [[a], [c]],
    [[a], [{ id: "b", localId: "a", createAt: 1 }]],
  ])
    expect(appendedMessagePosition(pane, before, after)).toBeUndefined();
});

test("desktop includes exactly fifteen physical pixels at 150% display scale", () => {
  vi.stubGlobal("devicePixelRatio", 1.5);
  const pane = document.createElement("section");
  Object.defineProperties(pane, {
    scrollHeight: { value: 583 },
    clientHeight: { value: 70 },
  });
  vi.spyOn(scrollRange, "clampedTimelineOffset").mockReturnValue(
    512.6666870117188,
  );
  pane.scrollTop = 502.6666564941406;
  expect(isWithinFollowDistance(pane)).toBe(true);
  pane.scrollTop = 502;
  expect(isWithinFollowDistance(pane)).toBe(false);
});

test("deep channel scrolls measure the visible range without reading every earlier post", () => {
  const pane = document.createElement("section");
  pane.getBoundingClientRect = () => new DOMRect(0, 10, 400, 60);
  let reads = 0;
  const posts = Array.from({ length: 240 }, (_, index) => {
    const row = document.createElement("article");
    row.dataset.postId = String(index);
    row.getBoundingClientRect = () => {
      reads++;
      return new DOMRect(0, index * 20 - pane.scrollTop + 10, 400, 20);
    };
    pane.append(row);
    return row;
  });
  posts[224].dataset.outgoing = "sending";
  pane.scrollTop = 4460.5;
  expect(measureTimeline(pane).anchors).toEqual([
    { id: "223", offset: -0.5, published: true },
    { id: "224", offset: 19.5, published: false },
    { id: "225", offset: 39.5, published: true },
    { id: "226", offset: 59.5, published: true },
  ]);
  expect(reads).toBeLessThanOrEqual(1 + Math.ceil(Math.log2(posts.length)) + 4);
  reads = 0;
  expect(measureTimeline(pane, false, posts[224]).anchors).toEqual([
    { id: "224", offset: 19.5, published: false },
  ]);
  expect(reads).toBe(1);
});

test("a grouped system event retains every visible ID at the top edge", () => {
  const pane = document.createElement("section");
  pane.getBoundingClientRect = () => new DOMRect(0, 20, 400, 50);
  pane.innerHTML =
    '<article data-post-id="before"></article><article data-post-id="event"><span data-post-id="member"></span></article><article data-post-id="next"></article>';
  const rows = pane.querySelectorAll<HTMLElement>("[data-post-id]");
  rows[0].getBoundingClientRect = () => new DOMRect(0, -20, 400, 20);
  rows[1].getBoundingClientRect = () => new DOMRect(0, 0, 400, 21);
  rows[2].getBoundingClientRect = () => new DOMRect(0, 0, 400, 20);
  rows[3].getBoundingClientRect = () => new DOMRect(0, 21, 400, 20);
  const ids = () => measureTimeline(pane).anchors.map(({ id }) => id);
  expect(ids()).toEqual(["event", "next"]);
  rows[2].getBoundingClientRect = rows[1].getBoundingClientRect;
  expect(ids()).toEqual(["event", "member", "next"]);
});

test("during thread entrance motion the painted replies can overlap out of order", () => {
  const pane = document.createElement("section");
  pane.dataset.selectionMotion = "up";
  pane.getBoundingClientRect = () => new DOMRect(0, 20, 400, 60);
  for (const [index, top] of [-14, 3, -2, 40].entries()) {
    const row = document.createElement("article");
    row.dataset.postId = String(index);
    row.getBoundingClientRect = () => new DOMRect(0, top, 400, 20);
    pane.append(row);
  }
  expect(measureTimeline(pane).anchors.map(({ id }) => id)).toEqual(["1", "3"]);
});

test("a hidden timeline does not read rows, even during a selection animation", () => {
  const pane = document.createElement("section");
  pane.dataset.selectionMotion = "down";
  const row = document.createElement("article");
  row.dataset.postId = "hidden";
  pane.append(row);
  const measure = vi.spyOn(row, "getBoundingClientRect");
  expect(measureTimeline(pane).anchors).toEqual([]);
  expect(measure).not.toHaveBeenCalled();
});
