import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { isAndroid } from "../build-platform.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import {
  onDocumentZoom,
  type ZoomAction,
  zoomKey,
} from "../desktop/zoom-key.ts";
import type { EntryLanguage } from "../entry/language.ts";
import { Chevron } from "./ChannelsFrame.tsx";
import { fencedMarkdown } from "./composer-markdown.ts";
import { ImageStage, MediaMark } from "./MediaViewer.tsx";
import { CodeCopy } from "./PublishedCodeReader.tsx";
import {
  PublishedReaderWindow,
  type ReaderOrigin,
  useReaderClipboard,
  useReaderDialog,
} from "./PublishedReaderWindow.tsx";
import { markedText } from "./search-result-text.ts";
import { type DiagramFrame, useDiagram } from "./use-diagram.ts";
import { useHorizontalRegion } from "./use-horizontal-region.ts";
import "./published-diagram.css";

const words = {
  ru: {
    title: "Схема",
    open: "Открыть схему",
    code: "Исходник",
    close: "Закрыть",
    back: "Назад",
    more: "Увеличить",
    less: "Уменьшить",
    fit: "Вписать или показать в исходном размере",
    invalid: "Ошибка в записи Mermaid",
    unavailable: "Не удалось построить схему",
    limit: "Схема слишком большая",
    loading: "Строим схему…",
    notice: "Копирование кода запрещено на этом устройстве.",
  },
  en: {
    title: "Diagram",
    open: "Open diagram",
    code: "Source",
    close: "Close",
    back: "Back",
    more: "Zoom in",
    less: "Zoom out",
    fit: "Fit or show at original size",
    invalid: "Invalid Mermaid syntax",
    unavailable: "Could not render diagram",
    limit: "Diagram too large",
    loading: "Rendering diagram…",
    notice: "Copying code is disabled on this device.",
  },
};
type DiagramProps = {
  highlight?: RegExp | null;
  text: string;
  info?: string;
  locale: EntryLanguage;
  origin: ReaderOrigin | null;
  section?: string;
  file?: string;
};

export function PublishedDiagram(props: DiagramProps) {
  const { file, text, info, locale } = props;
  const host = useRef<HTMLDivElement>(null);
  const [button, open] = useState<HTMLButtonElement | null>(null);
  const { preview, width, failed } = useDiagram(host, text);
  const labels = words[locale];
  const match = !!props.highlight && text.match(props.highlight) !== null;
  const frame = preview && "url" in preview ? preview : undefined;
  const height = file ? Infinity : isAndroid || width < 400 ? 300 : 320;
  const scale = frame
    ? Math.max(0.7, Math.min(1, width / frame.width, height / frame.height))
    : 1;
  const w = frame ? frame.width * scale : 0;
  const h = frame ? frame.height * scale : 0;
  const copy = !isAndroid && !file;
  return (
    <div
      ref={host}
      className="post-diagram"
      data-file={!!file || undefined}
      data-copy={copy || undefined}
      data-diagram=""
      data-match={match || undefined}
      data-quote-source={
        preview && "error" in preview
          ? undefined
          : "\n\n" + fencedMarkdown(text, info ?? "mermaid", "post") + "\n\n"
      }
    >
      {frame ? (
        <div className="post-diagram-picture post-code-desktop">
          <button
            type="button"
            className="post-diagram-open"
            aria-label={
              props.section ? `${labels.open}. ${props.section}` : labels.open
            }
            data-right={w > width + 1 || undefined}
            data-bottom={h > height + 1 || undefined}
            style={{
              width: file ? "100%" : Math.min(width, w) + 2,
              height: Math.min(height, h) + 2,
            }}
            onClick={(event) => open(event.currentTarget)}
          >
            <img
              alt=""
              src={frame.url}
              style={{ width: w, height: h }}
              draggable={false}
              onError={() => {
                open(null);
                failed();
              }}
            />
            <span>
              <MediaMark icon="expand" />
            </span>
          </button>
          {copy && <CodeCopy source={text} locale={locale} />}
          {button &&
            createPortal(
              <DiagramDialog
                {...props}
                button={button}
                frame={frame}
                close={() => open(null)}
              />,
              document.body,
            )}
        </div>
      ) : preview && "error" in preview ? (
        <DiagramError
          info={info}
          text={text}
          highlight={props.highlight}
          reason={labels[preview.error]}
          locale={locale}
        />
      ) : (
        <span className="diagram-pending">{labels.loading}</span>
      )}
    </div>
  );
}

function diagramSource(text: string, pattern?: RegExp | null) {
  if (!pattern) return text;
  return markedText(text, pattern).map((part) =>
    part.match ? <mark key={part.start}>{part.text}</mark> : part.text,
  );
}

function DiagramError({
  info,
  highlight,
  text,
  reason,
  locale,
}: {
  text: string;
  info?: string;
  reason: string;
  highlight?: RegExp | null;
  locale: EntryLanguage;
}) {
  const block = useRef<HTMLDivElement>(null);
  const permission = useReaderClipboard(block, block);
  const region = useHorizontalRegion<HTMLPreElement>(
    words[locale].code + " (Mermaid)",
  );
  return (
    <div ref={block} className="post-code-desktop diagram-error">
      <pre {...region}>
        <code data-fence-info={info ?? "mermaid"}>
          {diagramSource(text, highlight)}
        </code>
      </pre>
      <small data-diagram-reason>{reason}</small>
      {!isAndroid && (
        <CodeCopy source={text} locale={locale} permission={permission} />
      )}
    </div>
  );
}

function DiagramDialog({
  button,
  locale,
  file,
  text,
  frame,
  section,
  highlight,
  origin,
  close,
}: DiagramProps & {
  button: HTMLButtonElement;
  frame: DiagramFrame;
  close: () => void;
}) {
  const labels = words[locale];
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const permission = useReaderDialog(dialog, content, actions, button);
  const [source, showSource] = useState(false);
  const [{ fit, initial }, setFit] = useState({ fit: 1, initial: 1 });
  const [zoom, setZoom] = useState<number | "fit">();
  const scale = zoom === "fit" ? fit : (zoom ?? initial);
  const minimum = Math.min(0.2, fit, scale);
  const reader = useContext(PublishedReaderWindow);
  const room = reader?.roomTitle;
  const authorName = origin?.authorName ?? "";
  const inThread = origin?.inThread;
  useLayoutEffect(
    () =>
      reader?.open({ kind: "diagram", button, locale, authorName, inThread }),
    [reader, button, locale, authorName, inThread],
  );
  const location =
    file || [origin?.authorName, room].filter(Boolean).join(" · ");
  const step = useCallback(
    (action: ZoomAction) => {
      setZoom((current) => {
        if (action === "zoom-reset") return 1;
        const scale = current === "fit" ? fit : (current ?? initial);
        const next = Math.min(
          4,
          Math.max(minimum, action === "zoom-in" ? scale * 1.25 : scale / 1.25),
        );
        return next === fit ? "fit" : next;
      });
    },
    [initial, minimum, fit],
  );
  useLayoutEffect(() => {
    if (!source) return onDocumentZoom(step, content.current);
  }, [source, step]);
  useLayoutEffect(() => {
    const box = content.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const small = width <= 520;
      const fit = Math.min(
        small ? 1.12 : 1.25,
        Math.max(1, width - (small ? 48 : 112)) / frame.width,
        Math.max(1, height - (small ? 96 : 112)) / frame.height,
      );
      setFit({ fit, initial: Math.max(small ? 0.72 : 0.75, fit) });
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [frame.width, frame.height]);
  return (
    <WindowDialog
      ref={dialog}
      presentation="screen"
      coversViewport
      className="media-viewer diagram-dialog"
      aria-label={labels.title}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onKeyDown={(event) => {
        if (source) return;
        const action = zoomKey(event.nativeEvent);
        if (!action) return;
        event.preventDefault();
        step(action);
      }}
    >
      <header className="media-header" data-modes>
        <div className="diagram-heading">
          <button
            type="button"
            className="media-action"
            data-back={!!file || isAndroid || undefined}
            aria-label={labels.back}
            onClick={close}
          >
            <Chevron direction="back" />
          </button>
          <h2>
            {section || labels.title}
            {location && <small>{location}</small>}
          </h2>
        </div>
        <div className="media-modes">
          <button
            type="button"
            aria-pressed={!source}
            onClick={() => showSource(false)}
          >
            {labels.title}
          </button>
          <button
            type="button"
            aria-pressed={source}
            onClick={() => showSource(true)}
          >
            {labels.code}
          </button>
        </div>
        <div className="media-actions" ref={actions}>
          {!source && (
            <div className="diagram-zoom">
              <button
                className="media-action"
                type="button"
                aria-label={labels.less}
                aria-disabled={scale <= minimum}
                onClick={() => scale > minimum && step("zoom-out")}
              >
                −
              </button>
              <button
                className="media-action"
                type="button"
                title={labels.fit}
                aria-label={`${labels.fit} (${Math.round(scale * 100)}%)`}
                onClick={() => setZoom(scale === fit ? 1 : "fit")}
              >
                {Math.round(scale * 100)}%
              </button>
              <button
                className="media-action"
                type="button"
                aria-label={labels.more}
                aria-disabled={scale >= 4}
                onClick={() => scale < 4 && step("zoom-in")}
              >
                +
              </button>
            </div>
          )}
          {!source && <span className="diagram-divider" aria-hidden="true" />}
          <CodeCopy source={text} locale={locale} permission={permission} />
          {!file && !isAndroid && (
            <button
              type="button"
              className="media-action diagram-close"
              aria-label={labels.close}
              onClick={close}
            >
              <MediaMark icon="close" />
            </button>
          )}
        </div>
      </header>
      {source && !permission.allowed && (
        <p className="post-code-restriction">{labels.notice}</p>
      )}
      <section
        className={
          source
            ? "diagram-content post-code-reader-content"
            : "diagram-content"
        }
        aria-label={source ? labels.code : labels.title}
        ref={content}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Shared focus target for zoom, source scrolling and clipboard policy changes.
        tabIndex={0}
        data-source={source || undefined}
      >
        <ImageStage
          close={close}
          language={locale}
          zoom={{
            scale,
            fit,
            minimum,
            change: (value) => setZoom(value === fit ? "fit" : value),
          }}
        >
          <img
            src={frame.url}
            alt={section || labels.title}
            draggable={false}
            width={frame.width}
            height={frame.height}
          />
        </ImageStage>
        {source && (
          <>
            <span className="post-code-line-numbers" aria-hidden="true">
              {text
                .split("\n")
                .map((_, i) => i + 1)
                .join("\n")}
            </span>
            <pre>
              <code>{diagramSource(text, highlight)}</code>
            </pre>
          </>
        )}
      </section>
    </WindowDialog>
  );
}
