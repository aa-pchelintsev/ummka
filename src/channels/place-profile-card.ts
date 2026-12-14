import { isMobile } from "../build-platform.ts";

export function observeProfilePosition(
  measure: () => void,
  source: () => HTMLElement | null | undefined,
) {
  // A sibling can move the source without resizing it. Track just the
  // open desktop anchor and leave the dialog untouched while it is still.
  let previous: DOMRect | undefined;
  let frame: number | undefined;
  function followSource() {
    const rect = source()?.getBoundingClientRect();
    if (
      rect &&
      (rect.left !== previous?.left ||
        rect.top !== previous.top ||
        rect.bottom !== previous.bottom)
    ) {
      measure();
    }
    previous = rect;
    frame = requestAnimationFrame(followSource);
  }
  if (!isMobile) {
    previous = source()?.getBoundingClientRect();
    frame = requestAnimationFrame(followSource);
  }
  const view = window.visualViewport;
  window.addEventListener("resize", measure);
  view?.addEventListener("resize", measure);
  view?.addEventListener("scroll", measure);
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    window.removeEventListener("resize", measure);
    view?.removeEventListener("resize", measure);
    view?.removeEventListener("scroll", measure);
  };
}

export function placeProfileCard(
  dialog: HTMLDialogElement,
  anchor: Pick<DOMRect, "left" | "top" | "bottom">,
) {
  const view = window.visualViewport;
  const viewportLeft = view?.offsetLeft ?? 0;
  const viewportTop = view?.offsetTop ?? 0;
  const viewportWidth = view?.width ?? window.innerWidth;
  const viewportHeight = view?.height ?? window.innerHeight;
  const inset = 8;
  const gap = 4;
  const leftBound = viewportLeft + inset;
  const rightBound = viewportLeft + viewportWidth - inset;
  const topBound = viewportTop + inset;
  const bottomBound = viewportTop + viewportHeight - inset;
  const width = Math.max(0, Math.min(328, rightBound - leftBound));
  dialog.style.width = `${width}px`;
  // Use the available width on WebViews that predate container queries too.
  dialog.toggleAttribute("data-profile-compact", width <= 262);
  dialog.toggleAttribute("data-profile-tiny", width <= 174);
  dialog.style.left = `${Math.max(leftBound, Math.min(anchor.left, rightBound - width))}px`;
  dialog.style.maxHeight = `min(72dvh, 620px, ${Math.max(0, bottomBound - topBound)}px)`;
  const height = dialog.getBoundingClientRect().height;
  const belowTop = anchor.bottom + gap;
  const aboveBottom = anchor.top - gap;
  const below = bottomBound - belowTop;
  const above = aboveBottom - topBound;
  const top =
    height <= below || below >= above ? belowTop : aboveBottom - height;
  dialog.style.top = `${Math.max(topBound, Math.min(top, bottomBound - height))}px`;
}
