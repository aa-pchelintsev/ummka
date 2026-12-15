import type { ZoomAction } from "../desktop/zoom-key";
import type { openCachedPdf } from "../mattermost/cached-pdf.ts";

export type PdfDocument = Awaited<ReturnType<typeof openCachedPdf>>;
export type PdfSize = Awaited<ReturnType<PdfDocument["readPageSize"]>>;
export type PdfPlace = {
  page: number;
  fraction: number;
  zoom: number;
  horizontal: number;
};
export const beginning: PdfPlace = {
  page: 1,
  fraction: 0,
  zoom: 1,
  horizontal: 0,
};
export function pdfZoomStep(zoom: number, action: ZoomAction) {
  if (action === "zoom-reset") return 1;
  return Math.min(
    3,
    Math.max(0.5, zoom + (action === "zoom-in" ? 0.25 : -0.25)),
  );
}
export const maxPixels = 4_194_304;
const gap = 16;
type Paper = {
  number: number;
  top: number;
  height: number;
  size?: PdfSize;
};

export function pageLayout(
  pages: number,
  center: number,
  sizes: ReadonlyMap<number, PdfSize>,
  width: number,
  height: number,
  zoom: number,
) {
  const inset = width <= 740 ? 8 : 24;
  const paperWidth = Math.max(1, Math.min(660, width - 2 * inset) * zoom);
  const stageWidth = Math.max(width, paperWidth + 2 * inset);
  // Include enough neighbours even if they all have a very small height. The native page count can be large.
  const radius = 12 + Math.ceil(height / gap);
  const first = Math.max(1, center - radius),
    last = Math.min(pages, center + radius);
  const papers: Paper[] = [];
  const topInset = width <= 740 ? 8 : gap;
  let top = topInset;
  for (let number = first; number <= last; number++) {
    const size = sizes.get(number);
    const height = paperWidth * (size ? size.height / size.width : Math.SQRT2);
    papers.push({ number, top, height, size });
    top += height + gap;
  }
  return {
    papers,
    paperWidth,
    left: (stageWidth - paperWidth) / 2,
    topInset,
    width: stageWidth,
    height: top,
  };
}
export type PageLayout = ReturnType<typeof pageLayout>;

export function placeAt(
  layout: PageLayout,
  top: number,
  left: number,
  height: number,
  zoom: number,
  pages: number,
): PdfPlace {
  const last = layout.papers[layout.papers.length - 1];
  const atEnd = last.number === pages && top + height >= layout.height - 1;
  const line = top + height / 3;
  let page = last;
  if (!atEnd)
    for (const next of layout.papers) {
      if (next.top > line) break;
      page = next;
    }
  if (!atEnd && line < layout.papers[0].top) page = layout.papers[0];
  // Keep the part of the current sheet at the top of the reading viewport.
  return {
    page: page.number,
    fraction: (top - page.top) / Math.max(1, page.height),
    zoom,
    horizontal: left,
  };
}
export function viewportTiles(
  layout: PageLayout,
  viewport: { x: number; y: number; width: number; height: number },
  ratio: number,
) {
  const density = Math.min(
    Math.max(1, ratio),
    Math.sqrt(maxPixels / (viewport.width * viewport.height)),
  );
  const canvasWidth = Math.max(1, Math.floor(viewport.width * density));
  const canvasHeight = Math.max(
    1,
    Math.min(
      Math.floor(maxPixels / canvasWidth),
      Math.floor(viewport.height * density),
    ),
  );
  const pageWidth = Math.max(1, Math.floor(layout.paperWidth * density));
  const scale = pageWidth / layout.paperWidth;
  const originX = Math.round(viewport.x * scale);
  const originY = Math.round(viewport.y * scale);
  const tiles = [];
  for (const page of layout.papers) {
    if (!page.size) continue;
    const left = Math.round(layout.left * scale) - originX;
    const top = Math.round(page.top * scale) - originY;
    const fromX = Math.max(0, -left),
      fromY = Math.max(0, -top);
    const endX = Math.min(pageWidth, canvasWidth - left);
    const endY = Math.min(
      Math.ceil((page.size.height * pageWidth) / page.size.width),
      canvasHeight - top,
    );
    for (let y = fromY; y < endY; y += 1024)
      for (let x = fromX; x < endX; x += 1024) {
        tiles.push({
          number: page.number,
          left: left + x,
          top: top + y,
          region: {
            pageWidth,
            x,
            y,
            width: Math.min(1024, endX - x),
            height: Math.min(1024, endY - y),
          },
        });
      }
  }
  // The CSS size uses the same scale as the source pixels, avoiding a seam at fractional DPR.
  return { canvasWidth, canvasHeight, scale, originX, originY, tiles };
}
