import {
  createContext,
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import "./message-media.css";

export const MediaDownloads = createContext(true);

type Icon =
  | "alert"
  | "download"
  | "close"
  | "next"
  | "previous"
  | "message"
  | "expand"
  | "contract";
export function MediaMark({ icon }: { icon: Icon }) {
  const paths = {
    message:
      "M20 3H4a1 1 0 0 0-1 1v15l4-3h13a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1ZM7 8h10M7 12h6",
    expand: "M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5",
    contract: "M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5",
    alert: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 7v5m0 4h.01",
    download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
    close: "m6 6 12 12M18 6 6 18",
    next: "m9 5 7 7-7 7",
    previous: "m15 5-7 7 7 7",
  };
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[icon]} />
    </svg>
  );
}

function useMediaAction(identity?: string) {
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (identity === undefined) return;
    return () => {
      request.current?.abort();
    };
  }, [identity]);
  return () => {
    request.current?.abort();
    request.current = new AbortController();
    return request.current.signal;
  };
}

type MediaSaveProps = {
  actionText?: string;
  save?: (signal: AbortSignal) => Promise<unknown>;
  language: EntryLanguage;
  name: string;
  confirmation?: { label: string; retry?: () => void };
  tile?: (activate: () => void, disabled: boolean) => ReactNode;
};

export function MediaSave(props: MediaSaveProps) {
  return useContext(MediaDownloads) ? (
    <MediaSaveButton key={props.name} {...props} />
  ) : null;
}

function MediaSaveButton({
  save,
  language,
  name,
  tile,
  confirmation,
  actionText,
}: MediaSaveProps) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  const start = useMediaAction(name);
  const label =
    actionText ??
    confirmation?.label ??
    (language === "ru" ? "Скачать " : "Download ") + name;
  async function activate() {
    if (pending.current) return;
    if (confirmation) {
      confirmation.retry?.();
      return;
    }
    if (!save) return;
    pending.current = true;
    const signal = start();
    setBusy(true);
    setError("");
    try {
      if ((await save(signal)) === "missing") throw new Error("Missing file");
    } catch (cause) {
      if (!signal.aborted && cause !== "cancelled")
        setError(
          cause === "disabled"
            ? language === "ru"
              ? "Скачивание запрещено сервером"
              : "Downloads are disabled by the server"
            : language === "ru"
              ? "Не удалось скачать файл"
              : "Couldn’t download the file",
        );
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      {tile?.(activate, busy)}
      <button
        className={
          actionText
            ? "media-video-recovery"
            : confirmation?.retry
              ? "media-action media-action--text"
              : "media-action"
        }
        type="button"
        aria-label={label}
        title={label}
        disabled={busy}
        aria-disabled={confirmation && !confirmation.retry ? true : undefined}
        onClick={activate}
      >
        {confirmation?.retry ? label : <MediaMark icon="download" />}
        {actionText}
      </button>
      {error && (
        <small className="media-save-error" role="alert">
          {error}
        </small>
      )}
    </>
  );
}

export function MediaHeader({
  name,
  heading,
  children,
  save,
  language,
  close,
  closeRef,
  closeLabel,
  actions,
  hasModes = false,
}: {
  name: string;
  heading: string;
  children?: ReactNode;
  language: EntryLanguage;
  save?: (signal: AbortSignal) => Promise<unknown>;
  close: () => void;
  closeRef?: Ref<HTMLButtonElement>;
  closeLabel?: string;
  actions?: ReactNode;
  hasModes?: boolean;
}) {
  const label = closeLabel ?? (language === "ru" ? "Закрыть" : "Close");
  return (
    <div className="media-header" data-modes={hasModes || undefined}>
      <h2 id={heading} title={name}>
        {name}
      </h2>
      {children}
      <div className="media-actions">
        {actions}
        {save && <MediaSave name={name} language={language} save={save} />}
        <button
          ref={closeRef}
          type="button"
          className="media-action"
          aria-label={label}
          title={label}
          onClick={close}
        >
          <MediaMark icon="close" />
        </button>
      </div>
    </div>
  );
}

export type GalleryStep = {
  mixedMedia?: boolean;
  previous?: () => void;
  next?: () => void;
  index: number;
  count: number;
};
export function ImageStage({
  zoom,
  children,
  step,
  close,
  language,
}: {
  zoom?: {
    scale: number;
    fit: number;
    minimum: number;
    change: (scale: number) => void;
  };
  children: ReactNode;
  step?: GalleryStep;
  close: () => void;
  language: EntryLanguage;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const updateScale = useRef<(value: number) => void>(null);
  const external = !!zoom;
  const minimumScale = useEffectEvent(() => zoom?.minimum ?? 1);
  const doubleTapScale = useEffectEvent((current: number) => {
    const fit = zoom?.fit ?? 1;
    return current > fit ? fit : 2;
  });
  const reportScale = useEffectEvent((value: number) => zoom?.change(value));
  const dismiss = useEffectEvent(close);
  const navigate = useEffectEvent((direction: "previous" | "next") => {
    const change = step?.[direction];
    if (!change) return false;
    change();
    return true;
  });
  useEffect(() => {
    const box = stage.current;
    if (!box) return;
    const points = new Map<number, { x: number; y: number }>();
    let scale = 1,
      x = 0,
      y = 0,
      startX = 0,
      startY = 0,
      pinched = false,
      startDistance = 0,
      startScale = 1;
    const distance = () => {
      const [a, b] = [...points.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const midpoint = () => {
      const [a, b] = points.values();
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    const clamp = (n: number, limit: number) =>
      Math.max(-limit, Math.min(limit, n));
    const visibleImage = () =>
      box.querySelector<HTMLImageElement>("img:not([hidden])");
    let firstFrame = external;
    const paint = () => {
      const img = visibleImage();
      if (!img) return;
      const horizontal = Math.max(
        0,
        (img.offsetWidth * scale - box.clientWidth) / 2,
      );
      const vertical = Math.max(
        0,
        (img.offsetHeight * scale - box.clientHeight) / 2,
      );
      // Start oversized diagrams at their first row, then follow the reader.
      x = firstFrame ? horizontal : clamp(x, horizontal);
      y = firstFrame ? vertical : clamp(y, vertical);
      firstFrame = false;
      img.style.transform = `translate(${x}px,${y}px) scale(${scale})`;
    };
    type Point = { x: number; y: number };
    const setScale = (value: number, anchor?: Point, to = anchor) => {
      const next = Math.min(4, Math.max(minimumScale(), value));
      if (external && anchor && to) {
        const bounds = box.getBoundingClientRect();
        const cx = bounds.left + bounds.width / 2;
        const cy = bounds.top + bounds.height / 2;
        // Hold the diagram point under the cursor or moving pinch midpoint.
        x = to.x - cx - ((anchor.x - cx - x) * next) / scale;
        y = to.y - cy - ((anchor.y - cy - y) * next) / scale;
      }
      scale = next;
      paint();
      if (external) reportScale(scale);
    };
    updateScale.current = (value) => {
      // Commands keep the diagram point at the center of the viewport.
      // Pointer zoom has already adjusted the translation and scale together.
      x *= value / scale;
      y *= value / scale;
      scale = value;
      // Source hides the stage. Its resize observer will clamp the preserved
      // translation once the diagram is measurable again.
      if (firstFrame || box.clientHeight) paint();
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = (page: number) =>
        event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? page
          : event.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? 16
            : 1;
      const dy = event.deltaY * unit(box.clientHeight);
      if (!event.ctrlKey && !event.metaKey) {
        const dx = event.deltaX * unit(box.clientWidth);
        if (event.shiftKey && !dx) x -= dy;
        else {
          x -= dx;
          y -= dy;
        }
        paint();
        return;
      }
      setScale(scale * Math.exp(-dy * 0.01), {
        x: event.clientX,
        y: event.clientY,
      });
    };
    const dialog = external ? box.closest("dialog") : null;
    const pan = (event: KeyboardEvent) => {
      if (
        !box.clientHeight ||
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey
      )
        return;
      switch (event.key) {
        case "ArrowUp":
          y += 40;
          break;
        case "ArrowDown":
          y -= 40;
          break;
        case "ArrowLeft":
          x += 40;
          break;
        case "ArrowRight":
          x -= 40;
          break;
        default:
          return;
      }
      event.preventDefault();
      paint();
    };
    dialog?.addEventListener("keydown", pan);
    const outside = (x: number, y: number) => {
      const bounds = visibleImage()?.getBoundingClientRect();
      return (
        bounds &&
        (x < bounds.left ||
          x > bounds.right ||
          y < bounds.top ||
          y > bounds.bottom)
      );
    };
    let background = false;
    let backgroundRelease: { x: number; y: number } | undefined;
    let lastTap: { time: number; x: number; y: number } | undefined;
    let mouse = false;
    const toggleZoom = (event: MouseEvent) => {
      setScale(doubleTapScale(scale), { x: event.clientX, y: event.clientY });
    };
    const doubleClick = (event: MouseEvent) => {
      if (mouse && !pinched && !background) toggleZoom(event);
    };
    const down = (e: PointerEvent) => {
      mouse = e.pointerType === "mouse";
      if (mouse || points.size) lastTap = undefined;
      backgroundRelease = undefined;
      if (
        e.button !== 0 ||
        (e.target instanceof Element && e.target.closest("button, a"))
      )
        return;
      box.setPointerCapture(e.pointerId);
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (points.size === 1) {
        background =
          !external &&
          (!visibleImage() || Boolean(outside(e.clientX, e.clientY)));
        startX = e.clientX;
        startY = e.clientY;
        pinched = false;
      }
      if (points.size === 2) {
        pinched = true;
        startDistance = distance();
        startScale = scale;
      }
    };
    const move = (e: PointerEvent) => {
      const last = points.get(e.pointerId);
      if (!last) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) >= 10)
        background = false;
      const anchor = points.size === 2 ? midpoint() : undefined;
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (points.size === 2 && startDistance) {
        setScale((startScale * distance()) / startDistance, anchor, midpoint());
      } else if (points.size === 1 && (external || scale > 1)) {
        x += e.clientX - last.x;
        y += e.clientY - last.y;
        paint();
      }
    };
    const up = (e: PointerEvent) => {
      if (!points.delete(e.pointerId) || pinched) return;
      const dx = e.clientX - startX,
        dy = e.clientY - startY;
      if (scale === 1 && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
        navigate(dx < 0 ? "next" : "previous");
      } else if (Math.hypot(dx, dy) < 10) {
        if (background && (!visibleImage() || outside(e.clientX, e.clientY))) {
          backgroundRelease = { x: e.clientX, y: e.clientY };
          return;
        }
        if (mouse) return;
        const now = performance.now();
        if (
          lastTap &&
          now - lastTap.time < 350 &&
          Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24
        ) {
          toggleZoom(e);
          lastTap = undefined;
        } else lastTap = { time: now, x: e.clientX, y: e.clientY };
      }
    };
    const click = (e: MouseEvent) => {
      const release = backgroundRelease;
      backgroundRelease = undefined;
      if (
        release &&
        e.detail > 0 &&
        e.button === 0 &&
        !e.defaultPrevented &&
        !(e.target instanceof Element && e.target.closest("button, a")) &&
        Math.hypot(e.clientX - release.x, e.clientY - release.y) < 10
      ) {
        e.stopPropagation();
        dismiss();
      }
    };
    const cancel = (e: PointerEvent) => {
      lastTap = undefined;
      backgroundRelease = undefined;
      points.delete(e.pointerId);
      pinched = true;
    };
    if (external) box.addEventListener("wheel", wheel, { passive: false });
    const resize = external
      ? new ResizeObserver(() => {
          if (box.clientWidth && box.clientHeight) paint();
        })
      : undefined;
    if (resize) {
      resize.observe(box);
      const img = visibleImage();
      if (img) resize.observe(img);
    }
    // The gallery may promote a sharper decoded image without changing photos.
    const frames = new MutationObserver(() => {
      if (scale > 1) paint();
    });
    frames.observe(box, {
      subtree: true,
      childList: true,
      attributeFilter: ["hidden"],
    });
    box.addEventListener("pointerdown", down);
    box.addEventListener("pointermove", move);
    box.addEventListener("pointerup", up);
    box.addEventListener("pointercancel", cancel);
    box.addEventListener("click", click);
    box.addEventListener("dblclick", doubleClick);
    return () => {
      updateScale.current = null;
      dialog?.removeEventListener("keydown", pan);
      box.removeEventListener("wheel", wheel);
      resize?.disconnect();
      frames.disconnect();
      box.removeEventListener("pointerdown", down);
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerup", up);
      box.removeEventListener("pointercancel", cancel);
      box.removeEventListener("click", click);
      box.removeEventListener("dblclick", doubleClick);
    };
  }, [external]);
  useEffect(() => {
    if (zoom?.scale) updateScale.current?.(zoom.scale);
  }, [zoom?.scale]);
  return (
    <>
      <div className="media-stage" ref={stage}>
        {children}
      </div>
      <GallerySteps step={step} language={language} />
    </>
  );
}

export function GallerySteps({
  step,
  language,
}: {
  step?: GalleryStep;
  language: EntryLanguage;
}) {
  return (
    step &&
    (["previous", "next"] as const).map(
      (icon) =>
        step[icon] && (
          <button
            className={`media-action media-step ${icon}`}
            aria-keyshortcuts={icon === "previous" ? "ArrowLeft" : "ArrowRight"}
            key={icon}
            type="button"
            aria-label={
              step.mixedMedia
                ? language === "ru"
                  ? icon === "next"
                    ? "Следующий файл"
                    : "Предыдущий файл"
                  : icon === "next"
                    ? "Next file"
                    : "Previous file"
                : language === "ru"
                  ? icon === "next"
                    ? "Следующее изображение"
                    : "Предыдущее изображение"
                  : icon === "next"
                    ? "Next image"
                    : "Previous image"
            }
            onClick={step[icon]}
          >
            <MediaMark icon={icon} />
          </button>
        ),
    )
  );
}
