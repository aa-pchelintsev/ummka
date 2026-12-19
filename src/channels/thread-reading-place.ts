import { threadReplyEntranceY } from "./thread-selection-motion.ts";

export function firstVisibleThreadReply(pane: HTMLElement, bounds: DOMRect) {
  if (bounds.bottom <= bounds.top) return;
  const rows = pane.querySelectorAll<HTMLElement>(
    ".thread-reply [data-post-id]",
  );
  let start = 0;
  let end = rows.length;
  let first: { row: HTMLElement; top: number; shift: number } | undefined;
  let scan = false;
  while (start < end) {
    // At the start of a thread the first reply is often already in view.
    const index = start === 0 || scan ? start : Math.floor((start + end) / 2);
    const row = rows[index];
    const box = row.getBoundingClientRect();
    if (index !== start && !box.height) {
      // A missing layout box tells us nothing about the replies before it.
      scan = true;
      continue;
    }
    // Replies are ordered by layout position, even during the entrance animation.
    const shift = threadReplyEntranceY(row);
    if (box.bottom - shift <= bounds.top) {
      start = index + 1;
    } else {
      end = index;
      const top = box.top - shift;
      first = top < bounds.bottom ? { row, top, shift } : undefined;
    }
  }
  return first;
}
