import type {
  KeyboardEvent,
  PointerEvent,
  TouchEvent,
  WheelEvent,
} from "react";

export function startsTimelineDrag(
  event: PointerEvent<HTMLElement>,
  centering: boolean,
) {
  const pane = event.currentTarget;
  // A touch on the pane may start a pinch. Wait for one-finger movement.
  if (event.target !== pane || event.pointerType === "touch") return false;
  // Overlay scrollbars hit the pane inside clientWidth. Give a direct
  // press ownership before the browser delivers any movement.
  if (centering) return true;
  return (
    event.clientX >=
    pane.getBoundingClientRect().left +
      pane.clientWidth * (pane.currentCSSZoom ?? 1)
  );
}

// A stationary timeline edge receives no native scroll event. Honor scroll
// chaining from the input target before interpreting the gesture there.
function chainsToTimeline(pane: HTMLElement, target: Node, delta: number) {
  let item = target instanceof Element ? target : target.parentElement;
  while (item && item !== pane) {
    if (item instanceof HTMLElement && item.clientHeight > 0) {
      const style = getComputedStyle(item);
      if (["auto", "scroll", "overlay"].includes(style.overflowY)) {
        const remaining =
          delta < 0
            ? item.scrollTop
            : item.scrollHeight - item.clientHeight - item.scrollTop;
        if (
          remaining > 0 ||
          ["contain", "none"].includes(style.overscrollBehaviorY)
        )
          return false;
      }
    }
    item = item.parentElement;
  }
  return true;
}

export function createTimelineScrollInput(
  onScroll: (
    pane: HTMLElement,
    target: Node,
    delta: number,
    vertical: boolean,
  ) => void,
) {
  let touchPoint: { x: number; y: number; scrolling: boolean } | undefined;
  function read(
    pane: HTMLElement,
    target: EventTarget,
    delta: number,
    vertical = true,
  ) {
    if (
      !(target instanceof Node) ||
      !pane.contains(target) ||
      !chainsToTimeline(pane, target, delta)
    )
      return;
    onScroll(pane, target, delta, vertical);
  }
  return {
    resetTouch() {
      touchPoint = undefined;
    },
    handlers: {
      onWheel(event: WheelEvent<HTMLElement>) {
        if (
          event.defaultPrevented ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          event.shiftKey ||
          !event.deltaY
        )
          return;
        // Mixed-axis wheel input can move the feed even when horizontal
        // movement dominates. Only a vertical gesture pages a stationary edge.
        read(
          event.currentTarget,
          event.target,
          event.deltaY,
          Math.abs(event.deltaY) > Math.abs(event.deltaX),
        );
      },
      onTouchStartCapture({ touches }: TouchEvent<HTMLElement>) {
        const finger = touches[0];
        touchPoint =
          touches.length === 1
            ? {
                x: finger.clientX,
                y: finger.clientY,
                scrolling: false,
              }
            : undefined;
      },
      onTouchMoveCapture({
        touches,
        currentTarget,
        target,
      }: TouchEvent<HTMLElement>) {
        const previous = touchPoint;
        if (touches.length !== 1) {
          touchPoint = undefined;
          return;
        }
        if (!previous) return;
        const finger = touches[0];
        const delta = previous.y - finger.clientY;
        const horizontal = Math.abs(previous.x - finger.clientX);
        if (!previous.scrolling) {
          if (Math.max(Math.abs(delta), horizontal) <= 8) return;
          // A horizontal gesture keeps its axis even at a code block's
          // limit, where the browser cannot emit a nested scroll event.
          if (horizontal >= Math.abs(delta)) {
            touchPoint = undefined;
            return;
          }
        }
        touchPoint = {
          x: finger.clientX,
          y: finger.clientY,
          scrolling: true,
        };
        if (Math.abs(delta) > horizontal) read(currentTarget, target, delta);
      },
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        if (
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return;
        const target = event.target as HTMLElement;
        if (
          target.isContentEditable ||
          target.closest(
            "input, textarea, select, [contenteditable=true], audio[controls], video[controls]",
          ) ||
          (event.key === " " &&
            target.closest("button, [role=button], summary"))
        )
          return;
        if (
          ["ArrowUp", "PageUp", "Home"].includes(event.key) ||
          (event.key === " " && event.shiftKey)
        )
          read(event.currentTarget, target, -1);
        else if (["ArrowDown", "PageDown", "End", " "].includes(event.key))
          read(event.currentTarget, target, 1);
      },
    },
  };
}
