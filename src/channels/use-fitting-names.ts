import { useLayoutEffect, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { TimelineAuthor } from "./TimelinePost.tsx";

// Try complete lines in preference order. Zero selects the compact fallback.
export function useFittingNames<T extends HTMLElement>(
  names: readonly string[],
  author: TimelineAuthor,
  language: EntryLanguage,
) {
  const row = useRef<T>(null);
  const [limit, setLimit] = useState(1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reobserve the names and translated labels when their inputs change.
  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return;
    const measure = () => {
      const lines = node.querySelectorAll<HTMLElement>("[data-names]");
      for (const line of lines) {
        const count = Number(line.dataset.names);
        if (line.dataset.minRem) {
          const rem =
            parseFloat(getComputedStyle(document.documentElement).fontSize) ||
            16;
          if (node.clientWidth <= Number(line.dataset.minRem) * rem) continue;
        }
        if (line.scrollWidth <= line.clientWidth) {
          setLimit(count);
          return;
        }
      }
      setLimit(0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const part of node.querySelectorAll("[data-names] > span"))
      observer.observe(part);
    return () => observer.disconnect();
  }, [names, author, language]);
  return { row, limit };
}
