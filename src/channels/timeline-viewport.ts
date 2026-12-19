import type { RefObject } from "react";
import { isAndroid, isMobile } from "../build-platform.ts";
import { clampedTimelineOffset } from "./timeline-scroll-range.ts";

export type TimelineViewport = RefObject<HTMLElement | null>;
type Anchor = { id: string; offset: number; published: boolean };

// A browser scroll event does not distinguish an app-requested jump from a
// native scroll. Record the applied (possibly clamped) offset at each write.
// App writes and range clamps keep the same record. Replace it on reader
// movement, even when a layout pass samples it before the scroll event.
const scrollOffsets = new WeakMap<
  HTMLElement,
  { top: number; readerTop: number; movement: number }
>();

// Sample without consuming the reader's direction. A tap or editor correction
// can run before the frame and scroll handlers that use it for paging.
function scrollRecord(pane: HTMLElement) {
  const top = pane.scrollTop;
  const previous = scrollOffsets.get(pane);
  if (previous?.top === top) return previous;
  let movement = 0;
  if (previous) {
    // A shorter scroll range can clamp the offset without reader input.
    const end = Math.max(0, pane.scrollHeight - pane.clientHeight);
    const clamp = (offset: number) => Math.min(end, Math.max(0, offset));
    if (clamp(top) === clamp(previous.top)) {
      previous.top = top;
      return previous;
    }
    // During a drag, an intervening app write can be on the other side
    // of the pointer. Compare consecutive reader positions until delivery.
    const from = previous.movement ? previous.readerTop : previous.top;
    movement = clamp(top) - clamp(from) || previous.movement;
  }
  const record = { top, readerTop: top, movement };
  scrollOffsets.set(pane, record);
  return record;
}

export function trackTimelineReader(pane: HTMLElement) {
  const opening = scrollRecord(pane);
  return () =>
    scrollOffsets.get(pane) === opening && opening.top === pane.scrollTop;
}

function timelineExtent(pane: HTMLElement) {
  // The zero-height flex items move together on scroll. Their separation
  // retains the subpixel range lost when scrollHeight is rounded.
  const first = pane.firstElementChild?.getBoundingClientRect().top ?? 0;
  const last = pane.lastElementChild?.getBoundingClientRect().top ?? 0;
  return last - first - pane.getBoundingClientRect().height;
}

export function timelinePixelScale(pane: HTMLElement) {
  return (
    (pane.ownerDocument.defaultView?.devicePixelRatio ?? 1) *
    (pane.currentCSSZoom ?? 1)
  );
}

// The two integer CSSOM heights may differ from their exact difference by
// one CSS pixel. Clamping can additionally quantize to a device pixel.
export function scrollRangeRounding(pane: HTMLElement) {
  return 1 + 1 / timelinePixelScale(pane);
}

// SQLite projection and the rendered list use the same pre-layout reading position.
const observedScroll = new WeakMap<
  HTMLElement,
  ReturnType<typeof recordTimelineScroll>
>();

export function recordTimelineScroll(
  pane: HTMLElement,
  withinFollowDistance = isWithinFollowDistance(pane),
) {
  const top = pane.scrollTop;
  const maxTop = Math.max(0, pane.scrollHeight - pane.clientHeight);
  const sample = {
    top,
    maxTop,
    withinFollowDistance,
    extent:
      top >= maxTop - scrollRangeRounding(pane)
        ? timelineExtent(pane)
        : undefined,
  };
  observedScroll.set(pane, sample);
  return sample;
}

// WebKit can deliver a fractional scroll offset before notifying ResizeObserver.
// Only a smaller scroll range can clamp an offset that the reader already chose.
export function isTimelineRangeClamp(
  pane: HTMLElement,
  previous?: ReturnType<typeof recordTimelineScroll>,
) {
  if (!previous) return false;
  const top = pane.scrollTop;
  if (top >= previous.top) return false;
  const maxTop = Math.max(0, pane.scrollHeight - pane.clientHeight);
  const rounding = scrollRangeRounding(pane);
  if (
    previous.top < maxTop - rounding ||
    Math.abs(top - Math.min(previous.top, maxTop)) > rounding
  )
    return false;
  const shrank =
    maxTop < previous.maxTop ||
    (maxTop === previous.maxTop &&
      previous.extent !== undefined &&
      timelineExtent(pane) < previous.extent);
  return shrank && clampedTimelineOffset(pane, previous.top) === top;
}

export function isTimelineScrollPosition(
  pane: HTMLElement,
  previous: ReturnType<typeof recordTimelineScroll>,
) {
  return (
    pane.scrollTop === previous.top || isTimelineRangeClamp(pane, previous)
  );
}

export function observeTimelineContent(
  resize: ResizeObserver,
  prior: Set<Element>,
  pane: HTMLElement,
  rows: string,
) {
  const next = new Set([...pane.children, ...pane.querySelectorAll(rows)]);
  for (const element of prior)
    if (!next.has(element)) resize.unobserve(element);
  for (const element of next) if (!prior.has(element)) resize.observe(element);
  return next;
}

// A mixed-axis wheel may scroll the feed, a nested block, or both.
// Match the vertical displacement the available range actually permits.
export function matchesTimelineWheel(
  pane: HTMLElement,
  start: number,
  delta: number,
) {
  const end = Math.max(0, pane.scrollHeight - pane.clientHeight);
  // Wheel pixels use viewport coordinates. scrollTop uses the pane's
  // local coordinates, including when CSS zoom scales the workspace.
  const localDelta = delta / (pane.currentCSSZoom ?? 1);
  const target = Math.min(end, Math.max(0, start + localDelta));
  return (
    (pane.scrollTop - start) * delta > 0 &&
    Math.abs(pane.scrollTop - target) <= scrollRangeRounding(pane)
  );
}

// Layout may see a reader offset before the browser delivers scroll.
// Leave the direction for the handler that decides whether to page.
export function pendingTimelineMovement(pane: HTMLElement) {
  return scrollRecord(pane).movement;
}

export function observeTimelineOffset(pane: HTMLElement) {
  const record = scrollRecord(pane);
  const movement = record.movement;
  record.movement = 0;
  return movement;
}

export function setTimelineScrollTop(pane: HTMLElement, top: number) {
  const record = scrollRecord(pane);
  pane.scrollTop = top;
  record.top = pane.scrollTop;
}

// DOM rectangles include CSS zoom. scrollTop, the requested inset and
// the temporary entrance translation are all in layout pixels.
export function positionTimelineTarget(
  pane: HTMLElement,
  target: Element,
  position: "center" | number,
  entranceY = 0,
) {
  // WebKit can still be applying the previous zoom to the scroll offset.
  // Read it before measuring the target so both belong to the same layout.
  const current = pane.scrollTop;
  const viewport = pane.getBoundingClientRect();
  const bounds = target.getBoundingClientRect();
  const zoom = pane.currentCSSZoom ?? 1;
  const inset =
    position === "center"
      ? (viewport.height - bounds.height) / (2 * zoom)
      : position;
  setTimelineScrollTop(
    pane,
    current + (bounds.top - viewport.top) / zoom - inset - entranceY,
  );
}

export function isReadingVisible(pane: HTMLElement) {
  return pane.ownerDocument.visibilityState === "visible";
}

export function isTimelineAtEnd(pane: HTMLElement) {
  return pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 2;
}

// The native inverted list compares its offset in Android pixels or iOS points.
export function isWithinFollowDistance(pane: HTMLElement) {
  const distance = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
  const density = isAndroid ? window.devicePixelRatio : 1;
  const scale = density * (pane.currentCSSZoom ?? 1);
  const limit = isMobile ? 60 / scale : 10;
  if (Math.abs(distance - limit) > scrollRangeRounding(pane))
    return distance <= limit;
  // Only the cutoff needs the engine's exact maximum. The real pane stays put.
  const maximum = clampedTimelineOffset(pane, pane.scrollHeight);
  const exact = maximum === undefined ? distance : maximum - pane.scrollTop;
  if (isAndroid) return Math.round(exact * scale) <= 60;
  // CSSOM can expose two float32 offsets whose subtraction crosses the inclusive
  // cutoff. Allow their rounding error, bounded below one physical scroll step.
  const rounding = Math.min(
    (Math.abs(pane.scrollTop) + Math.abs(maximum ?? pane.scrollTop)) * 2 ** -24,
    0.5 / (window.devicePixelRatio * (pane.currentCSSZoom ?? 1)),
  );
  return exact <= limit + rounding;
}

function followsLiveEnd(pane: HTMLElement) {
  if (!isReadingVisible(pane)) return false;
  const saved = observedScroll.get(pane);
  return saved && isTimelineScrollPosition(pane, saved)
    ? saved.withinFollowDistance
    : isWithinFollowDistance(pane);
}

type RowIdentity = {
  id: string;
  localId?: string;
  outgoing?: unknown;
  createAt: number;
};

function sameRow(a: RowIdentity, b: RowIdentity) {
  return (
    a.id === b.id ||
    a.id === b.localId ||
    a.localId === b.id ||
    (a.localId !== undefined && a.localId === b.localId)
  );
}

/** An ordinary layout update keeps its existing anchor. Only an append chooses a new position. */
export function appendedMessagePosition(
  pane: HTMLElement,
  previous: readonly RowIdentity[],
  next: readonly RowIdentity[],
  compareMissingTail = (a: RowIdentity, b: RowIdentity) =>
    a.createAt - b.createAt,
  followWhileHidden?: boolean,
) {
  const prior = previous.at(-1),
    tail = next.at(-1);
  if (
    !tail ||
    previous === next ||
    (!isReadingVisible(pane) && followWhileHidden === undefined) ||
    (prior && !prior.outgoing && !tail.outgoing && sameRow(prior, tail))
  )
    return;
  // Published replies may arrive immediately before a pending local message.
  // Match confirmations to the pending row even if several arrive in one commit.
  let published = prior;
  for (let i = previous.length - 2; published?.outgoing; i--)
    published = previous[i];
  const boundary = published
    ? next.findIndex((row) => sameRow(row, published))
    : -1;
  const known = new Set(
    previous.flatMap((row) => (row.localId ? [row.id, row.localId] : [row.id])),
  );
  const added = next
    .slice(boundary + 1)
    .some(
      (row) =>
        (boundary >= 0 ||
          !published ||
          compareMissingTail(row, published) > 0) &&
        !known.has(row.id) &&
        !(row.localId && known.has(row.localId)),
    );
  if (!added) return;
  const follow = isReadingVisible(pane)
    ? followsLiveEnd(pane)
    : followWhileHidden;
  return follow ? "end" : "anchor";
}

export function firstVisibleTimelineRow(
  rows: ArrayLike<HTMLElement>,
  bounds: DOMRect,
  entranceY?: (row: HTMLElement) => number,
) {
  let start = 0;
  let end = rows.length;
  let first:
    | { index: number; row: HTMLElement; top: number; shift: number }
    | undefined;
  let scan = false;
  while (start < end) {
    // Check the first row before splitting the range.
    const index = start === 0 || scan ? start : Math.floor((start + end) / 2);
    const row = rows[index];
    const box = row.getBoundingClientRect();
    if (
      index !== start &&
      (!box.height || row.parentElement?.hasAttribute("data-post-id"))
    ) {
      // A missing box or a nested system event cannot rule out earlier rows.
      scan = true;
      continue;
    }
    // Thread anchors follow layout position throughout the entrance animation.
    const shift = entranceY?.(row) ?? 0;
    if (box.bottom - shift <= bounds.top) {
      start = index + 1;
    } else {
      end = index;
      const top = box.top - shift;
      first = top < bounds.bottom ? { index, row, top, shift } : undefined;
    }
  }
  return first;
}

export function measureTimeline(
  pane: HTMLElement,
  followEnd = false,
  row?: HTMLElement,
) {
  const atBottom = isReadingVisible(pane) && isTimelineAtEnd(pane);
  const anchors: Anchor[] = [];
  const place = { atBottom, top: pane.scrollTop, anchors };
  if (followEnd && atBottom) return place;
  const bounds = pane.getBoundingClientRect();
  if (bounds.bottom <= bounds.top) return place;
  const rows = row
    ? [row]
    : pane.querySelectorAll<HTMLElement>("[data-post-id]");
  function addAnchor(row: HTMLElement, top: number) {
    const id = row.dataset.postId;
    if (id)
      anchors.push({
        id,
        offset: top - bounds.top,
        published: !row.hasAttribute("data-outgoing"),
      });
  }
  let start = 0;
  // Reaction and history reads use painted coordinates. While replies slide
  // into place these can be out of order, so retain the forward scan.
  if (!row && !pane.hasAttribute("data-selection-motion")) {
    const first = firstVisibleTimelineRow(rows, bounds);
    if (!first) return place;
    addAnchor(first.row, first.top);
    start = first.index + 1;
  }
  for (let i = start; i < rows.length; i++) {
    const current = rows[i];
    const box = current.getBoundingClientRect();
    if (box.top >= bounds.bottom) break;
    if (box.bottom > bounds.top) addAnchor(current, box.top);
  }
  return place;
}

export type TimelinePlace = ReturnType<typeof measureTimeline>;

export type TimelineScrollCorrection = {
  top: number;
  remainder: number;
  clamped?: boolean;
};

export function restoreTimelineAnchor(
  pane: HTMLElement,
  row: HTMLElement,
  place: { top: number; offset: number },
  correction?: TimelineScrollCorrection,
): TimelineScrollCorrection {
  // WebKit quantizes scrollTop. Carry the unapplied fraction while the reader stays put.
  const remainder = correction?.top === place.top ? correction.remainder : 0;
  const offset =
    row.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  const current = pane.scrollTop;
  if (offset === place.offset) return { top: current, remainder };
  // Client rects include CSS zoom, while scrollTop is in local CSS pixels.
  const desired =
    current + (offset - place.offset) / (pane.currentCSSZoom ?? 1) + remainder;
  const target = Math.min(
    Math.max(0, desired),
    pane.scrollHeight - pane.clientHeight,
  );
  if (target !== current) setTimelineScrollTop(pane, target);
  const top = pane.scrollTop;
  return {
    top,
    // A clipped write ends at the physical boundary. Carry only quantization
    // from a reachable target into the next layout correction.
    remainder: target !== desired ? 0 : target - top,
    clamped: Math.abs(target - desired) > 1,
  };
}

export type ReadingPosition = "latest" | readonly string[];

export function readingPosition(
  pane: HTMLElement,
  latest: boolean,
  purpose: "bookmark" | "commit" = "bookmark",
): ReadingPosition {
  if (purpose === "commit" && latest && followsLiveEnd(pane)) return "latest";
  const bookmarkEnd = purpose === "bookmark" && latest;
  const place = measureTimeline(pane, bookmarkEnd);
  if (place.atBottom && bookmarkEnd) return "latest";
  const published = place.anchors
    .filter((anchor) => anchor.published)
    .map((anchor) => anchor.id);
  // A viewport filled by an outgoing post still belongs to the live end.
  // The DOM scroller keeps its local ID as the visual anchor.
  return latest && !published.length && place.anchors.length
    ? "latest"
    : published;
}
