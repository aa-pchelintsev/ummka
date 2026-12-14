// Both readers use the physical range for direction. A reply marker may
// precede a tall outgoing message, so measure its distance in viewport pixels.
export function timelinePageReach(
  pane: Element,
  direction: "up" | "down" | "older" | "newer",
  marker?: Element,
) {
  const up = direction === "up" || direction === "older";
  const top = pane.scrollTop;
  const bottom = pane.scrollHeight - pane.clientHeight - top;
  let distance = up ? top : bottom;
  let height = pane.clientHeight;
  if (marker) {
    const box = marker.getBoundingClientRect();
    const view = pane.getBoundingClientRect();
    if (up ? box.top > view.bottom + 0.5 : box.bottom < view.top - 0.5) return;
    distance = up ? view.top - box.bottom : box.top - view.bottom;
    height = view.height;
  }
  const atEdge = distance <= (marker ? 0.5 : 1);
  if (!atEdge && (up ? top > bottom : bottom > top)) return;
  if (distance > height * 4) return;
  return { atEdge, remote: distance <= height * 3 };
}

// A speculative page has exactly one owner. Taking it transfers cancellation
// to the foreground read. Never keep a second direction or an obsolete cursor.
export function timelinePreparation<
  T extends {
    direction: string;
    cursor: unknown;
    controller: AbortController;
  },
>() {
  let page: T | undefined;
  function cancel() {
    page?.controller.abort();
    page = undefined;
  }
  function matches(direction: T["direction"], cursor: T["cursor"]) {
    return page?.direction === direction && page.cursor === cursor;
  }
  return {
    cancel,
    get current() {
      return page;
    },
    prepare(direction: T["direction"], cursor: T["cursor"], start: () => T) {
      if (page && matches(direction, cursor)) return page;
      cancel();
      page = start();
      return page;
    },
    take(direction: T["direction"], cursor: T["cursor"]) {
      if (!matches(direction, cursor)) return;
      const result = page;
      page = undefined;
      return result;
    },
  };
}
