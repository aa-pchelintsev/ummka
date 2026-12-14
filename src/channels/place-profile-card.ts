export function observeProfileViewport(measure: () => void) {
  const view = window.visualViewport;
  window.addEventListener("resize", measure);
  view?.addEventListener("resize", measure);
  view?.addEventListener("scroll", measure);
  return () => {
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
