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
    nodes: { node: Text; end: number; mention: boolean }[];
  }[] = [];
  const walker = document.createTreeWalker(
    body,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );
  let previous: Element | null = null;
  let group: (typeof groups)[number] | undefined;
  while (walker.nextNode()) {
    if (walker.currentNode instanceof Element) {
      const formula = walker.currentNode;
      if (
        formula instanceof HTMLElement &&
        formula.dataset.formula !== undefined
      ) {
        group = undefined;
        if (formula.dataset.formula.matchAll(pattern).next().value) {
          const range = document.createRange();
          range.selectNodeContents(formula);
          ranges.push(range);
        }
      }
      if (walker.currentNode.matches("br, hr, .published-inline-emoji"))
        group = undefined;
      continue;
    }
    const node = walker.currentNode as Text;
    if (!node.data.length) continue;
    const element = node.parentElement;
    const button = element?.closest("button");
    const literal = element?.closest<HTMLElement>("bdi[data-mention-literal]")
      ?.dataset.mentionLiteral;
    if (
      element?.closest("[hidden], [aria-hidden=true], [data-formula]") ||
      (button && literal === undefined)
    ) {
      group = undefined;
      continue;
    }
    const block = element?.closest(textBlock) ?? body;
    if (!group || block !== previous) {
      group = { text: "", nodes: [] };
      groups.push(group);
      previous = block;
    }
    group.text += literal ?? node.data;
    group.nodes.push({
      node,
      end: group.text.length,
      mention: literal !== undefined,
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
      range.setStart(
        nodes[start].node,
        nodes[start].mention ? 0 : from - (nodes[start - 1]?.end ?? 0),
      );
      range.setEnd(
        nodes[end].node,
        nodes[end].mention
          ? nodes[end].node.length
          : through - (nodes[end - 1]?.end ?? 0),
      );
      ranges.push(range);
    }
  }
  return ranges;
}
