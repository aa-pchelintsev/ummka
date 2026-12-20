import { threadReplyEntranceY } from "./thread-selection-motion.ts";
import { firstVisibleTimelineRow } from "./timeline-viewport.ts";

export function firstVisibleThreadReply(pane: HTMLElement, bounds: DOMRect) {
  if (bounds.bottom <= bounds.top) return;
  return firstVisibleTimelineRow(
    pane.querySelectorAll<HTMLElement>(".thread-reply [data-post-id]"),
    bounds,
    threadReplyEntranceY,
  );
}
