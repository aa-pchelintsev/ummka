import { createContext } from "react";

export const SearchPostHighlight = createContext<{
  postId: string;
  pattern: RegExp;
} | null>(null);
export const searchHighlightName = "ummka-search-result";

const textBlock =
  "address, blockquote, div, h1, h2, h3, h4, h5, h6, li, p, pre, td, th";

export function searchPostRanges(body: HTMLElement, pattern: RegExp) {
  const ranges: Range[] = [];
  const groups: {
    text: string;
    nodes: { node: Text | HTMLElement; end: number; atomic: boolean }[];
  }[] = [];
  const walker = document.createTreeWalker(
    body,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );
  let previous: Element | null = null;
  let group: (typeof groups)[number] | undefined;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    // Diagram previews highlight their frame. A CSS range over the image
    // paints an opaque rectangle over all labels and connectors.
    if (node instanceof HTMLElement && node.hasAttribute("data-diagram")) {
      group = undefined;
      continue;
    }
    if (node.parentElement?.closest("[data-formula],[data-diagram]")) continue;
    if (
      node instanceof Element &&
      node.matches("br, hr, .published-inline-emoji")
    )
      group = undefined;
    if (
      !(
        node instanceof Text ||
        (node instanceof HTMLElement && node.hasAttribute("data-formula"))
      )
    )
      continue;
    const element = node.parentElement;
    const button = element?.closest("button");
    const literal =
      node instanceof HTMLElement
        ? node.dataset.formula
        : element?.closest<HTMLElement>("bdi[data-mention-literal]")?.dataset
            .mentionLiteral;
    if (
      element?.closest("[hidden], [aria-hidden=true]") ||
      (button && literal === undefined)
    ) {
      group = undefined;
      continue;
    }
    const source = literal ?? node.textContent;
    if (!source) continue;
    const block = element?.closest(textBlock) ?? body;
    if (!group || block !== previous) {
      group = { text: "", nodes: [] };
      groups.push(group);
      previous = block;
    }
    group.text += source;
    group.nodes.push({
      node,
      end: group.text.length,
      atomic: literal !== undefined,
    });
  }
  for (const { text, nodes } of groups) {
    let start = 0;
    let end = 0;
    for (const match of text.matchAll(pattern)) {
      const from = match.index;
      const through = from + match[0].length;
      while (nodes[start].end <= from) start++;
      end = Math.max(start, end);
      while (nodes[end].end < through) end++;
      const range = document.createRange();
      const first = nodes[start];
      const last = nodes[end];
      if (first.node instanceof HTMLElement) range.setStartBefore(first.node);
      else
        range.setStart(
          first.node,
          first.atomic ? 0 : from - (nodes[start - 1]?.end ?? 0),
        );
      if (last.node instanceof HTMLElement) range.setEndAfter(last.node);
      else
        range.setEnd(
          last.node,
          last.atomic ? last.node.length : through - (nodes[end - 1]?.end ?? 0),
        );
      ranges.push(range);
    }
  }
  return ranges;
}
