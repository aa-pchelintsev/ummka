import { type RefObject, useEffect, useLayoutEffect, useState } from "react";
import { diagramImage } from "./mermaid-image.ts";
import { scheduleDiagram } from "./mermaid-queue.ts";
import type { DiagramResult } from "./mermaid-render.ts";

export type DiagramFrame = { url: string; width: number; height: number };
type Preview = DiagramFrame | Extract<DiagramResult, { error: string }>;

export function useDiagram(host: RefObject<HTMLElement | null>, text: string) {
  const [width, measure] = useState(0);
  const [visible, start] = useState(false);
  const [drawing, setDrawing] = useState<DiagramResult>();
  const [preview, setPreview] = useState<Preview>();
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    const size = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 2)
        measure(Math.floor(entry.contentRect.width) - 2);
    });
    size.observe(node);
    const sight = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          start(true);
          sight.disconnect();
        }
      },
      { rootMargin: "300px" },
    );
    sight.observe(node);
    return () => {
      size.disconnect();
      sight.disconnect();
    };
  }, [host]);
  useEffect(() => {
    if (!width || !visible) return;
    // A live window resize should not spawn a new worker on every frame.
    let cancel: (() => void) | undefined;
    const id = setTimeout(() => {
      cancel = scheduleDiagram({ text, width }, setDrawing);
    }, 80);
    return () => {
      clearTimeout(id);
      cancel?.();
    };
  }, [text, width, visible]);
  useLayoutEffect(() => {
    if (!drawing) return;
    if ("error" in drawing) {
      setPreview(drawing);
      return;
    }
    let url: string | undefined;
    const root = document.documentElement;
    const paint = () => {
      if (url) URL.revokeObjectURL(url);
      try {
        const svg = diagramImage(
          drawing.svg,
          root.dataset.appearance === "dark" ? "dark" : "light",
        );
        url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        setPreview({ width: drawing.width, height: drawing.height, url });
      } catch {
        setPreview({ error: "unavailable" });
      }
    };
    paint();
    const theme = new MutationObserver(paint);
    theme.observe(root, { attributeFilter: ["data-appearance"] });
    return () => {
      theme.disconnect();
      if (url) URL.revokeObjectURL(url);
    };
  }, [drawing]);
  return { preview, width, failed: () => setPreview({ error: "unavailable" }) };
}
