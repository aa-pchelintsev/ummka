import type { MouseEvent, PointerEvent, WheelEvent } from "react";
import { useSyncExternalStore } from "react";

const media = "(max-width: 740px) and (pointer: coarse)";
const action = ".timeline-post-actions";
const interactive = [
  "a[href]",
  "button",
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  "pre",
  "code",
  "table",
  "audio[controls]",
  "video[controls]",
  "[contenteditable]",
  "[role=button]",
  "[role=link]",
  "[tabindex]",
  ".custom-user-status-mark",
].join(",");

function touchLayout() {
  return typeof matchMedia === "function" && matchMedia(media).matches;
}

function watchTouchLayout(notify: () => void) {
  const query = typeof matchMedia === "function" ? matchMedia(media) : null;
  query?.addEventListener?.("change", notify);
  return () => query?.removeEventListener?.("change", notify);
}

export function useTimelinePostTouchLayout() {
  return useSyncExternalStore(watchTouchLayout, touchLayout);
}

function hitPost(element: EventTarget | null, timeline: HTMLElement) {
  if (!(element instanceof Element)) return null;
  const row = element.closest<HTMLElement>(".timeline-post");
  if (
    !row ||
    !timeline.contains(row) ||
    row.matches("[data-outgoing], [data-editing]")
  )
    return null;
  const control = element.closest(interactive);
  const more = control?.matches(action) === true;
  if (control && row.contains(control) && control !== row && !more) return null;
  return { row, more };
}

const selecting = () => document.getSelection()?.isCollapsed === false;

function openBodyThread(row: HTMLElement) {
  // Activate the row itself so the frame retains the actual opener.
  row.focus({ preventScroll: true });
  row.click();
}

function suppressReleaseClick() {
  // A menu opened before pointerup can put its backdrop under the finger.
  const owner = new AbortController();
  document.addEventListener("pointerdown", () => owner.abort(), {
    capture: true,
    once: true,
    signal: owner.signal,
  });
  document.addEventListener(
    "click",
    (event) => {
      if (!event.detail) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      owner.abort();
    },
    { capture: true, signal: owner.signal },
  );
}

export function isTimelineWheel(event: WheelEvent<HTMLElement>) {
  return (
    !event.defaultPrevented &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    Math.abs(event.deltaY) > Math.abs(event.deltaX)
  );
}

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

export function createTimelinePostTouch(inChannel = false) {
  let press: {
    hit: ReturnType<typeof hitPost>;
    touch: boolean;
    pointer: number;
    x: number;
    y: number;
    selected: boolean;
    blocked: boolean;
    timer?: ReturnType<typeof setTimeout>;
  } | null = null;
  function cancel() {
    if (!press) return;
    clearTimeout(press.timer);
    press.blocked = true;
  }
  function showMenu() {
    if (
      !press?.touch ||
      !press.hit ||
      press.blocked ||
      press.selected ||
      press.hit.more ||
      !press.hit.row.isConnected
    )
      return;
    const button = press.hit.row.querySelector<HTMLButtonElement>(action);
    cancel();
    if (button && !button.disabled) {
      suppressReleaseClick();
      button.click();
    }
  }
  return {
    onPointerDownCapture(event: PointerEvent<HTMLElement>) {
      cancel();
      press = null;
      const touch = event.pointerType === "touch";
      if (
        !event.isPrimary ||
        (!touch &&
          (event.pointerType !== "mouse" || event.button !== 0 || !inChannel))
      )
        return;
      const hit = hitPost(
        touch
          ? document.elementFromPoint(event.clientX, event.clientY)
          : event.target,
        event.currentTarget,
      );
      if (touch && !hit) return;
      press = {
        hit,
        touch,
        pointer: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        selected: selecting(),
        blocked: false,
      };
      if (touch && hit && !hit.more && !press.selected)
        press.timer = setTimeout(showMenu, 200);
    },
    onPointerMoveCapture(event: PointerEvent<HTMLElement>) {
      if (
        press?.pointer === event.pointerId &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8
      )
        cancel();
    },
    onPointerUpCapture(event: PointerEvent<HTMLElement>) {
      if (!press || press.pointer !== event.pointerId) return;
      clearTimeout(press.timer);
      const hit = hitPost(
        press.touch
          ? document.elementFromPoint(event.clientX, event.clientY)
          : event.target,
        event.currentTarget,
      );
      if (
        hit?.row !== press.hit?.row ||
        hit?.more !== press.hit?.more ||
        Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8
      )
        cancel();
      if (press.touch && press.selected && !press.blocked)
        document.getSelection()?.removeAllRanges();
    },
    onPointerCancelCapture(event: PointerEvent<HTMLElement>) {
      if (press?.pointer === event.pointerId) cancel();
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      if (press?.pointer === event.pointerId && !press.touch) cancel();
    },
    onContextMenuCapture(event: MouseEvent<HTMLElement>) {
      if (
        press?.touch &&
        press.hit &&
        !press.hit.more &&
        !press.selected &&
        press.hit.row.querySelector(action)
      ) {
        event.preventDefault();
        showMenu();
      }
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      const gesture = press;
      if (event.detail === 0) return;
      press = null;
      if (
        event.button ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      const hit = gesture?.touch
        ? gesture.hit
        : hitPost(event.target, event.currentTarget);
      if (!hit || (!gesture?.touch && hit.more)) return;
      if (gesture && !gesture.touch && gesture.hit?.row !== hit.row) return;
      if (gesture?.touch) {
        clearTimeout(gesture.timer);
        event.preventDefault();
        event.stopPropagation();
      }
      if (gesture?.blocked || gesture?.selected || selecting()) return;
      if (hit.more) {
        hit.row.querySelector<HTMLButtonElement>(action)?.click();
      } else if (
        inChannel &&
        hit.row.hasAttribute("data-body-opens-thread") &&
        (gesture?.touch || event.detail === 1)
      ) {
        openBodyThread(hit.row);
      }
    },
  };
}
