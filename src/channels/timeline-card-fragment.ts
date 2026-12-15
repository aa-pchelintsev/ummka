export type ReadingFragment = {
  row: HTMLElement;
  parts: { node: HTMLElement; offset: number }[];
};

export function captureCardFragment(
  pane: HTMLElement,
  row: HTMLElement,
  entranceY = 0,
): ReadingFragment | undefined {
  const cards = row.querySelector(
    ":scope > .timeline-post-body > .published-post-cards",
  );
  const firstCard = cards?.querySelector(
    "[data-published-card], .message-link-card",
  );
  const preview = row.querySelector(
    ":scope > .timeline-post-body .post-body-disclosure :is([data-markdown-image], [data-diagram])",
  );
  if (!firstCard && !preview) return;
  const bounds = pane.getBoundingClientRect();
  const top = bounds.top + entranceY,
    bottom = bounds.bottom + entranceY;
  const parts: ReadingFragment["parts"] = [];
  const includeVisible = (node: Element) => {
    if (!(node instanceof HTMLElement)) return;
    const bounds = node.getBoundingClientRect();
    if (
      bounds.height &&
      bounds.bottom > top &&
      bounds.top < bottom &&
      getComputedStyle(node).visibility === "visible"
    )
      parts.push({ node, offset: bounds.top - top });
  };
  // A deferred preview can change height above the reading line while the
  // next paragraph in this same post stays on screen.
  if (preview && preview.getBoundingClientRect().top <= top) {
    const body = preview.closest(".published-post");
    if (body) {
      // The list top is fixed even when a pending caption moves later items.
      for (const block of body.querySelectorAll(
        ":scope > :not(ul,ol,blockquote), li, blockquote > p",
      ))
        includeVisible(block);
    }
    if (parts.length) return { row, parts };
  }
  if (!cards || !firstCard || firstCard.getBoundingClientRect().top > top)
    return;
  for (const child of cards.querySelectorAll(
    ":scope > [data-published-card-origin] > *, :scope > .message-link-card",
  )) {
    if (child.hasAttribute("data-published-card")) {
      const bounds = child.getBoundingClientRect();
      if (bounds.bottom <= top || bounds.top >= bottom) continue;
      const start = parts.length;
      for (const part of child.querySelectorAll(
        "[data-published-card-part], [data-published-disclosure-action]",
      ))
        includeVisible(part);
      // A floating thumbnail spans several lines. At the reading line,
      // restore the adjacent text before falling back to the image.
      const thumbnail = parts.findIndex(
        ({ node, offset }, i) =>
          i >= start &&
          node.dataset.publishedCardPart === "thumbnail" &&
          offset <= 0,
      );
      if (thumbnail >= 0) {
        const adjacent = parts.findIndex(
          ({ offset }, i) => i > thumbnail && offset <= 0,
        );
        if (adjacent > thumbnail)
          parts.splice(adjacent, 0, ...parts.splice(thumbnail, 1));
      }
    } else if (child.matches(".message-link-card")) {
      for (const part of child.children) includeVisible(part);
    } else includeVisible(child);
  }
  // Attachments, reactions and any other sections following the cards
  // participate in the same row's reading position.
  for (
    let next = cards.nextElementSibling;
    next;
    next = next.nextElementSibling
  )
    includeVisible(next);
  if (parts.length) return { row, parts };
}

export function visibleCardPart(pane: HTMLElement, fragment?: ReadingFragment) {
  if (!fragment || !pane.contains(fragment.row)) return;
  return fragment.parts.find(
    ({ node, offset }) =>
      fragment.row.contains(node) &&
      node.getBoundingClientRect().height > Math.max(0, -offset) &&
      getComputedStyle(node).visibility === "visible",
  );
}
