import { useLayoutEffect, useRef, useState } from "react";

export function useHorizontalRegion<T extends HTMLElement>(label: string) {
  const ref = useRef<T>(null);
  const [scrollable, setScrollable] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // WebKit needs an explicit keyboard target for an overflowing block.
    const fit = () => setScrollable(element.scrollWidth > element.clientWidth);
    fit();
    // Android 7 WebView can measure the region but has no resize observer.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);
  const keyboardRegion = scrollable
    ? {
        role: "region",
        tabIndex: 0,
        "aria-label": label,
      }
    : undefined;
  return { ref, ...keyboardRegion };
}
