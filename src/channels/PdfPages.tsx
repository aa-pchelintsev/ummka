import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { onDocumentZoom, type ZoomAction, zoomKey } from "../desktop/zoom-key";
import type { EntryLanguage } from "../entry/language.ts";
import { CachedPdfError } from "../mattermost/cached-pdf.ts";
import { PdfSurface } from "./PdfSurface.tsx";
import { pdfCopy } from "./pdf-copy.ts";
import {
  beginning,
  type PdfDocument,
  type PdfPlace,
  type PdfSize,
  pageLayout,
  pdfZoomStep,
  placeAt,
} from "./pdf-layout.ts";

type Reading = { width: number; height: number; x: number; y: number };
type Props = {
  onPresent?: () => void;
  document: PdfDocument;
  language: EntryLanguage;
  places: Map<string, PdfPlace>;
  openingPlace?: PdfPlace;
  fileId: string;
  name: string;
  fail: (error: unknown) => void;
};
export function PdfPages({
  onPresent,
  document: doc,
  language,
  places,
  openingPlace,
  fileId,
  name,
  fail,
}: Props) {
  const text = pdfCopy[language];
  const view = useRef<HTMLElement>(null);
  const pageStatus = useId();
  const [initial] = useState(
    () => openingPlace ?? places.get(fileId) ?? beginning,
  );
  const [center, setCenter] = useState(initial.page);
  const [zoom, setZoom] = useState(initial.zoom);
  const restore = useRef<PdfPlace | null>(
    initial === beginning ? null : initial,
  );
  const current = useRef<PdfPlace>(initial);
  const jump = useRef<number | null>(null);
  const [viewport, setViewport] = useState<Reading>({
    width: 0,
    height: 0,
    x: 0,
    y: 0,
  });
  const [sizes, setSizes] = useState(() => new Map<number, PdfSize>());
  const [accessible, setAccessible] = useState(() => new Map<number, string>());
  const layout = useMemo(
    () =>
      pageLayout(
        doc.pages,
        center,
        sizes,
        viewport.width,
        viewport.height,
        zoom,
      ),
    [doc.pages, center, sizes, viewport.width, viewport.height, zoom],
  );
  const visible = layout.papers.filter(
    (p) =>
      p.top + p.height >= viewport.y && p.top <= viewport.y + viewport.height,
  );
  const first = visible[0]?.number ?? center,
    last = visible.at(-1)?.number ?? center;
  const ready = viewport.width > 0 && viewport.height > 0;
  const readPosition = useCallback(() => {
    const node = view.current;
    if (!node?.clientWidth || !node.clientHeight) return;
    const next = {
      width: node.clientWidth,
      height: node.clientHeight,
      x: node.scrollLeft,
      y: node.scrollTop,
    };
    setViewport((prev) =>
      prev.x === next.x &&
      prev.y === next.y &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next,
    );
  }, []);
  const resizing = useEffectEvent(() => {
    const node = view.current;
    if (
      !node ||
      (viewport.width === node.clientWidth &&
        viewport.height === node.clientHeight)
    )
      return;
    restore.current ??= current.current;
    readPosition();
  });
  const beforeSizeChange = useEffectEvent(() => {
    const node = view.current;
    if (node && ready)
      restore.current ??= placeAt(
        layout,
        node.scrollTop,
        node.scrollLeft,
        viewport.height,
        zoom,
        doc.pages,
      );
  });
  useLayoutEffect(() => {
    const node = view.current;
    if (!node) return;
    let raf = 0;
    const scroll = () => {
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          readPosition();
        });
    };
    const resize = new ResizeObserver(() => resizing());
    node.addEventListener("scroll", scroll, { passive: true });
    resize.observe(node);
    readPosition();
    return () => {
      node.removeEventListener("scroll", scroll);
      resize.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [readPosition]);
  useLayoutEffect(() => {
    const node = view.current;
    if (!node || !ready) return;
    const saved = restore.current;
    if (saved) {
      const paper = layout.papers.find((p) => p.number === saved.page);
      if (paper) {
        node.scrollTop =
          jump.current === paper.number
            ? Math.max(0, paper.top - layout.topInset)
            : paper.top + saved.fraction * paper.height;
        jump.current = null;
        node.scrollLeft = saved.horizontal;
      }
      restore.current = null;
      readPosition();
    }
    const place = placeAt(
      layout,
      saved ? node.scrollTop : viewport.y,
      saved ? node.scrollLeft : viewport.x,
      viewport.height,
      zoom,
      doc.pages,
    );
    current.current = place;
    places.set(fileId, place);
    const nearStart =
      layout.papers[0].number > 1 && place.page <= layout.papers[0].number + 3;
    const end = layout.papers[layout.papers.length - 1].number;
    const nearEnd = end < doc.pages && place.page >= end - 3;
    if (nearStart || nearEnd) {
      restore.current = place;
      setCenter(place.page);
    }
  }, [layout, ready, readPosition, zoom, doc.pages, places, fileId, viewport]);
  const onError = useEffectEvent(fail);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    async function load() {
      const found = new Map<number, PdfSize>();
      for (let n = first; n <= last; n++)
        if (!sizes.has(n)) {
          const size = await doc.readPageSize(n);
          if (!live) return;
          found.set(n, size);
        }
      if (found.size) {
        beforeSizeChange();
        setSizes((old) => new Map([...old, ...found]));
      }
    }
    void load().catch((e: unknown) => {
      if (live) onError(e);
    });
    return () => {
      live = false;
    };
  }, [doc, first, last, sizes, ready]);
  // Keep extracted strings only for pages a screen reader can currently reach.
  useEffect(() => {
    if (!ready) return;
    let live = true;
    async function read() {
      const found = new Map<number, string>();
      for (let n = first; n <= last; n++) {
        try {
          found.set(n, (await doc.readPage(n)).text || text.scan);
        } catch (e) {
          if (e instanceof CachedPdfError && e.reason === "textLimit")
            found.set(n, text.textLimit);
          else throw e;
        }
        if (!live) return;
      }
      setAccessible(found);
    }
    void read().catch((e: unknown) => {
      if (live) onError(e);
    });
    return () => {
      live = false;
    };
  }, [doc, first, last, ready, text]);
  const active = ready
    ? placeAt(layout, viewport.y, viewport.x, viewport.height, zoom, doc.pages)
        .page
    : initial.page;
  function move(page: number) {
    page = Math.max(1, Math.min(doc.pages, page));
    const existing = layout.papers.find((p) => p.number === page);
    if (existing && view.current) {
      restore.current = null;
      jump.current = null;
      view.current.scrollTop = Math.max(0, existing.top - layout.topInset);
      current.current = placeAt(
        layout,
        view.current.scrollTop,
        view.current.scrollLeft,
        view.current.clientHeight,
        zoom,
        doc.pages,
      );
      readPosition();
    } else {
      restore.current = { page, zoom, fraction: 0, horizontal: 0 };
      jump.current = page;
      setCenter(page);
    }
  }
  function magnify(amount: number) {
    const next = Math.min(3, Math.max(0.5, Math.round(amount * 4) / 4));
    if (next === zoom) return;
    restore.current = {
      ...current.current,
      zoom: next,
      horizontal: (viewport.x * next) / zoom,
    };
    setZoom(next);
  }
  const gesture = useRef<{ distance: number; zoom: number } | null>(null);
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);
  function distance(a: React.Touch, b: React.Touch) {
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  }
  const group = useRef<HTMLDivElement>(null);
  const zoomDocument = useEffectEvent((action: ZoomAction) => {
    magnify(pdfZoomStep(zoom, action));
  });
  const keyboard = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || event.defaultPrevented || event.altKey) return;
    if (event.metaKey || event.ctrlKey) {
      const action = zoomKey(event);
      if (!action) return;
      zoomDocument(action);
    } else if (event.target === view.current && event.key === "Home") move(1);
    else if (event.target === view.current && event.key === "End")
      move(doc.pages);
    else return;
    event.preventDefault();
  });
  useLayoutEffect(() => {
    const node = group.current;
    const listen = (event: KeyboardEvent) => keyboard(event);
    node?.addEventListener("keydown", listen);
    const stop = onDocumentZoom((action) => zoomDocument(action), node);
    return () => {
      stop();
      node?.removeEventListener("keydown", listen);
    };
  }, []);
  return (
    <div className="pdf-reading" ref={group}>
      <div className="pdf-toolbar" role="toolbar" aria-label={text.pages}>
        <div className="pdf-page-controls">
          <button
            type="button"
            aria-label={text.prev}
            aria-disabled={active <= 1}
            onClick={() => {
              if (active > 1) move(active - 1);
            }}
          >
            ‹
          </button>
          <span className="pdf-counter" id={pageStatus} role="status">
            <span className="pdf-page-word">{text.page} </span>
            {active} {text.of} {doc.pages}
          </span>
          <button
            type="button"
            aria-label={text.next}
            aria-disabled={active >= doc.pages}
            onClick={() => {
              if (active < doc.pages) move(active + 1);
            }}
          >
            ›
          </button>
        </div>
        <div className="pdf-zoom-controls">
          <button
            type="button"
            aria-label={text.zoomOut}
            aria-disabled={zoom <= 0.5}
            onClick={() => magnify(zoom - 0.25)}
          >
            −
          </button>
          <button
            type="button"
            className="pdf-percent"
            aria-label={`${text.zoom} ${Math.round(zoom * 100)} %, ${text.fit}`}
            aria-disabled={zoom === 1 || undefined}
            onClick={() => magnify(1)}
          >
            {Math.round(zoom * 100)} %
          </button>
          <button
            type="button"
            aria-label={text.zoomIn}
            aria-disabled={zoom >= 3}
            onClick={() => magnify(zoom + 0.25)}
          >
            +
          </button>
        </div>
        <span className="pdf-accessible" role="status">
          {zoom === 1 ? text.fit : `${text.zoom} ${Math.round(zoom * 100)} %`}
        </span>
      </div>
      <section
        className="pdf-scroll"
        role="document"
        aria-label={text.document(name)}
        aria-describedby={pageStatus}
        data-pdf-focus
        // biome-ignore lint/a11y/noNoninteractiveTabindex: The named scrolling document owns focus and native keyboard scrolling.
        tabIndex={0}
        ref={view}
        onTouchStart={(e) => {
          if (e.touches.length === 2) {
            lastTap.current = null;
            gesture.current = {
              distance: distance(e.touches[0], e.touches[1]),
              zoom,
            };
          }
        }}
        onTouchMove={(e) => {
          const g = gesture.current;
          if (e.touches.length === 2 && g && g.distance > 0)
            magnify(
              (g.zoom * distance(e.touches[0], e.touches[1])) / g.distance,
            );
        }}
        onTouchEnd={(e) => {
          if (gesture.current) {
            if (!e.touches.length) gesture.current = null;
            return;
          }
          if (e.touches.length || e.changedTouches.length !== 1) return;
          const point = e.changedTouches[0],
            now = performance.now(),
            prior = lastTap.current;
          if (
            prior &&
            now - prior.time < 320 &&
            Math.hypot(point.clientX - prior.x, point.clientY - prior.y) < 20
          ) {
            lastTap.current = null;
            magnify(zoom === 1 ? 1.5 : 1);
          } else
            lastTap.current = { time: now, x: point.clientX, y: point.clientY };
        }}
        onTouchCancel={() => {
          gesture.current = null;
          lastTap.current = null;
        }}
      >
        <div
          className="pdf-stage"
          style={{ height: layout.height, width: layout.width }}
        >
          {visible.map((paper) => (
            // biome-ignore lint/a11y/useSemanticElements: A PDF sheet is a reading group, independent of form controls.
            <section
              className="pdf-paper"
              role="group"
              aria-roledescription={text.page.toLowerCase()}
              aria-label={`${text.page} ${paper.number} ${text.of} ${doc.pages}`}
              key={paper.number}
              style={{
                left: layout.left,
                top: paper.top,
                height: paper.height,
                width: layout.paperWidth,
              }}
            >
              <p className="pdf-accessible">{accessible.get(paper.number)}</p>
            </section>
          ))}
          {ready && (
            <PdfSurface
              onPresent={onPresent}
              document={doc}
              layout={layout}
              viewport={viewport}
              fail={fail}
            />
          )}
        </div>
      </section>
    </div>
  );
}
