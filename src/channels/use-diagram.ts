import { type RefObject, useEffect, useLayoutEffect, useState } from "react";
import { diagramImage } from "./mermaid-image.ts";
import { scheduleDiagram } from "./mermaid-queue.ts";
import type { DiagramResult } from "./mermaid-render.ts";

export type DiagramFrame = { url: string; width: number; height: number };
type Preview = DiagramFrame | Extract<DiagramResult, { error: string }>;

export function useDiagram(host: RefObject<HTMLElement | null>, text: string) {
  const [width, measure] = useState(0);
  const [visible, setVisible] = useState(false);
  const [layout, setLayout] = useState<{
    text: string;
    width: number;
    drawing: DiagramResult;
  }>();
  const drawing = layout?.drawing;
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
      (entries) => setVisible(entries[entries.length - 1].isIntersecting),
      {
        root: node.closest(".media-doc-body, .timeline-scroll, .thread-feed"),
        rootMargin: "300px 0px",
      },
    );
    sight.observe(node);
    return () => {
      size.disconnect();
      sight.disconnect();
    };
  }, [host]);
  useEffect(() => {
    // Keep the last frame during a resize and reuse it on an unchanged revisit.
    if (!width || !visible || (layout?.width === width && layout.text === text))
      return;
    // A live window resize should not spawn a new worker on every frame.
    let cancel: (() => void) | undefined;
    const id = setTimeout(() => {
      cancel = scheduleDiagram({ text, width }, (drawing) => {
        // A responsive layout is a replacement for the same diagram. Commit
        // the new width without discarding a working frame or its live opener.
        const retain =
          "error" in drawing &&
          layout?.text === text &&
          "svg" in layout.drawing;
        setLayout({ text, width, drawing: retain ? layout.drawing : drawing });
      });
    }, 80);
    return () => {
      clearTimeout(id);
      cancel?.();
    };
  }, [text, width, visible, layout]);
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
