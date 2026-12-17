import type { RefObject } from "react";
import { showPostArrival } from "./post-arrival.ts";
import {
  type PublishedLinkLanding,
  type PublishedReadingOrigin,
  publishedOriginLink,
} from "./published-reading-history.ts";
import { revealReadingLink } from "./reading-disclosure.ts";
import { setTimelineScrollTop } from "./timeline-viewport.ts";

function scrollReadingLinkIntoView(
  pane: HTMLElement,
  row: HTMLElement,
  link: HTMLAnchorElement,
  offsetInPost: number | undefined,
) {
  const linkBounds = link.getBoundingClientRect();
  const paneBounds = pane.getBoundingClientRect();
  const shift =
    offsetInPost === undefined
      ? 0
      : linkBounds.top - row.getBoundingClientRect().top - offsetInPost;
  // The thread viewport is clipped by its frame while its ResizeObserver
  // is still applying the new height after the return bar changes.
  const frameBounds = pane.closest(".timeline-frame")?.getBoundingClientRect();
  const top = Math.max(paneBounds.top, frameBounds?.top ?? paneBounds.top);
  const bottom = Math.min(
    paneBounds.bottom,
    frameBounds?.bottom ?? paneBounds.bottom,
  );
  const outside = linkBounds.bottom <= top || linkBounds.top >= bottom;
  const partlyHidden = linkBounds.top < top || linkBounds.bottom > bottom;
  if (!outside && !(partlyHidden && Math.abs(shift) > 1)) return false;
  const targetTop =
    pane.scrollTop +
    (linkBounds.top < top
      ? Math.floor(linkBounds.top - top)
      : Math.ceil(linkBounds.bottom - bottom));
  setTimelineScrollTop(pane, targetTop);

  // At the end of a thread the old feed height can limit the scroll range.
  return paneBounds.bottom > bottom + 1 && pane.scrollTop < targetTop - 1;
}

export function restoreReadingLink(
  host: RefObject<HTMLElement | null>,
  origin: PublishedReadingOrigin,
  landed: (notice?: PublishedLinkLanding) => void,
) {
  let frame: number;
  let revealed = false;
  let checkedResize = false;
  let clear: (() => void) | undefined;
  const focus = () => {
    const pane = host.current?.querySelector<HTMLElement>(
      origin.rootId
        ? ".thread-feed"
        : ".channels-conversation .timeline-scroll",
    );
    const row = pane?.querySelector<HTMLElement>(
      `[data-post-id="${CSS.escape(origin.postId)}"]`,
    );
    if (!pane || !row || row.closest("[inert], [hidden]")) return;
    const destination = publishedOriginLink(row, origin.link);
    const link = "link" in destination ? destination.link : undefined;
    if (!revealed && link && revealReadingLink(link, origin.link.expanded)) {
      revealed = true;
      frame = requestAnimationFrame(focus);
      return;
    }
    const offset = origin.reading.anchors[0]?.offset;
    if (offset !== undefined)
      setTimelineScrollTop(
        pane,
        pane.scrollTop +
          row.getBoundingClientRect().top -
          pane.getBoundingClientRect().top -
          offset,
      );
    const visibleLink =
      link && !link.closest("[inert], [hidden]") ? link : null;
    if (visibleLink) {
      const limitedByFrame = scrollReadingLinkIntoView(
        pane,
        row,
        visibleLink,
        origin.link.offsetInPost,
      );
      if (limitedByFrame && !checkedResize) {
        // Give the size observer one rendering step.
        checkedResize = true;
        frame = requestAnimationFrame(focus);
        return;
      }
    } else {
      row.tabIndex = -1;
    }
    (visibleLink ?? row).focus({ preventScroll: true });
    clear = showPostArrival(row);
    landed(
      "notice" in destination
        ? destination.notice
        : visibleLink
          ? undefined
          : "unmatchedLink",
    );
  };
  frame = requestAnimationFrame(focus);
  return () => {
    cancelAnimationFrame(frame);
    clear?.();
  };
}
