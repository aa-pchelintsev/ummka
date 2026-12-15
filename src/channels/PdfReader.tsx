import {
  type Ref,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { onDocumentZoom } from "../desktop/zoom-key";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { CachedPdfError } from "../mattermost/cached-pdf.ts";
import type { ObservedOriginal } from "../mattermost/observed-original.ts";
import { DraftFileIcon } from "./DraftFileIcon.tsx";
import { FileOpenError } from "./FileOpenError.tsx";
import { MediaHeader } from "./MediaViewer.tsx";
import { PdfPages } from "./PdfPages.tsx";
import { pdfCopy } from "./pdf-copy.ts";
import {
  beginning,
  type PdfDocument,
  type PdfPlace,
  pdfZoomStep,
} from "./pdf-layout.ts";
import { attachmentSize } from "./post-attachment-cards.ts";

export type ReaderConnection = Pick<
  TeamWorkspace["connection"],
  | "observeOriginal"
  | "openCachedPdf"
  | "saveCachedAttachment"
  | "openOriginalInViewer"
>;
type Props = {
  inlineErrorAt?: HTMLButtonElement;
  inlineStatusRef?: Ref<HTMLDivElement>;
  onPresent?: () => void;
  connection: ReaderConnection;
  download?: (signal: AbortSignal) => Promise<unknown>;
  online: boolean;
  fileId: string;
  postId: string | null;
  workspace?: number;
  checkingAccess: boolean;
  headerAction?: import("react").ReactNode;
  name: string;
  author: string;
  context: string;
  heading: string;
  language: EntryLanguage;
  closeButton: Ref<HTMLButtonElement>;
  close: () => void;
  places: Map<string, PdfPlace>;
};
type Problem =
  | "password"
  | "invalid"
  | "size"
  | "unsupported"
  | "storage"
  | "missing"
  | "closed";
function problem(error: unknown): Problem {
  if (
    error instanceof CachedPdfError &&
    (error.reason === "password" ||
      error.reason === "invalid" ||
      error.reason === "size" ||
      error.reason === "storage" ||
      error.reason === "unsupported" ||
      error.reason === "missing" ||
      error.reason === "closed")
  )
    return error.reason;
  return "storage";
}
function disabled(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    error.kind === "mobile_download_disabled"
  );
}
export function PdfReader({
  inlineErrorAt,
  inlineStatusRef,
  onPresent,
  connection,
  download,
  online,
  fileId,
  postId,
  headerAction,
  checkingAccess,
  workspace,
  name,
  author,
  context,
  heading,
  language,
  closeButton,
  close,
  places,
}: Props) {
  const text = pdfCopy[language];
  const [state, setState] = useState<ObservedOriginal>({ status: "checking" });
  const [opened, setOpened] = useState<PdfDocument | null>(null);
  const [failure, setFailure] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<
    | "noViewer"
    | "missing"
    | "policy"
    | "externalFailed"
    | "externalOffline"
    | null
  >(null);
  const [acting, setActing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const subscriber = useRef<ReturnType<
    ReaderConnection["observeOriginal"]
  > | null>(null);
  const controller = useRef<AbortController | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const followsContent = useRef(true);
  const [downloaded, setDownloaded] = useState(false);
  const closeSelection = useEffectEvent(close);
  const onlineAtOpen = useRef(online);
  const currentlyOnline = useRef(online);
  useEffect(() => {
    currentlyOnline.current = online;
  }, [online]);
  const transferLifetime = onPresent ? "whileObserved" : "account";
  useEffect(() => {
    if (workspace !== undefined) {
      setState({ status: "ready" });
      return;
    }
    let live = true,
      initial = true;
    let handle: ReturnType<ReaderConnection["observeOriginal"]>;
    const changed = (observed: ObservedOriginal) => {
      if (!live) return;
      if (observed.status === "receiving") setDownloaded(true);
      if (
        initial &&
        observed.status === "missing" &&
        onlineAtOpen.current &&
        currentlyOnline.current
      ) {
        initial = false;
        queueMicrotask(() => {
          if (!live) return;
          if (currentlyOnline.current) handle.start(transferLifetime);
          else setState(observed);
        });
        return;
      }
      setState(observed);
      if (observed.status !== "checking") initial = false;
    };
    try {
      handle = connection.observeOriginal(fileId, changed);
    } catch (error) {
      setState(
        error === "unknown_connection"
          ? { status: "closed" }
          : { status: "failed", error },
      );
      return;
    }
    subscriber.current = handle;
    return () => {
      live = false;
      handle.close();
      controller.current?.abort();
      subscriber.current = null;
    };
  }, [connection, fileId, workspace, transferLifetime]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: An explicit retry opens a new native document for the same ready file.
  useEffect(() => {
    if (state.status !== "ready") return;
    let live = true;
    const opening = new AbortController();
    let current: PdfDocument | undefined;
    setFailure(null);
    void connection
      .openCachedPdf(fileId, workspace, opening.signal)
      .then(async (doc) => {
        if (!live) {
          await doc.close();
          return;
        }
        current = doc;
        setOpened(doc);
      })
      .catch((error: unknown) => {
        if (live) setFailure(problem(error));
      });
    return () => {
      live = false;
      opening.abort();
      setOpened(null);
      if (current) void current.close().catch(() => {});
    };
  }, [connection, fileId, state.status, attempt, workspace]);
  const failedPage = useCallback(
    (error: unknown) => setFailure(problem(error)),
    [],
  );
  useEffect(() => {
    if (state.status === "closed" || failure === "closed") closeSelection();
  }, [state.status, failure]);
  const save =
      workspace === undefined ? connection.saveCachedAttachment : undefined,
    show =
      workspace === undefined ? connection.openOriginalInViewer : undefined;
  const hasAction = !checkingAccess && Boolean(save || show);
  async function systemAction() {
    if (controller.current) return;
    setNotice(null);
    if (show && !online) {
      setNotice("externalOffline");
      return;
    }
    const active = new AbortController();
    controller.current = active;
    setActing(true);
    try {
      const outcome = save
        ? await save(postId, fileId, name, active.signal, online)
        : await show?.(postId, fileId, active.signal);
      if (
        !active.signal.aborted &&
        (outcome === "missing" || outcome === "no_viewer")
      )
        setNotice(outcome === "missing" ? "missing" : "noViewer");
    } catch (error) {
      if (!active.signal.aborted)
        setNotice(disabled(error) ? "policy" : "externalFailed");
    } finally {
      if (controller.current === active) controller.current = null;
      if (!active.signal.aborted) setActing(false);
    }
  }
  function obtain() {
    setFailure(null);
    setNotice(null);
    subscriber.current?.start(transferLifetime);
  }
  const action = save ? text.save : text.external;
  const systemButton = (inState: boolean) =>
    hasAction && (
      <button
        type="button"
        className={
          inState
            ? inlineErrorAt
              ? "panel-state__action"
              : "pdf-state-action"
            : "media-action"
        }
        data-pdf-focus={inState || undefined}
        aria-label={action}
        aria-describedby={inState ? stateDetail : undefined}
        aria-disabled={acting || undefined}
        onClick={() => void systemAction()}
      >
        {!inState && (
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              d={
                save
                  ? "M12 3v12m-4-4 4 4 4-4M4 17v4h16v-4"
                  : "M13 5h6v6m0-6-9 9m9 0v5H5V5h5"
              }
            />
          </svg>
        )}
        {inState && action}
      </button>
    );
  const receiving =
    state.status === "receiving" || state.status === "cancelling";
  const visible = state.status === "ready" && opened && !failure;
  // Own shortcuts from the moment the modal opens. Do not write a reading
  // position for a canceled download or intercept keys for an inline card.
  const [openingPlace, setOpeningPlace] = useState<PdfPlace>();
  useLayoutEffect(() => {
    if (visible) {
      setOpeningPlace(undefined);
      return;
    }
    return onDocumentZoom((action) => {
      const saved = places.get(fileId) ?? beginning;
      setOpeningPlace((pending) => {
        const current = pending ?? saved;
        const zoom = pdfZoomStep(current.zoom, action);
        return {
          ...current,
          zoom,
          horizontal: (current.horizontal * zoom) / current.zoom,
        };
      });
    }, content.current);
  }, [visible, places, fileId]);
  const canRetry =
    state.status === "failed" ||
    state.status === "cancelled" ||
    state.status === "busy";
  const canObtain =
    workspace === undefined &&
    (canRetry || state.status === "missing" || failure === "missing");
  const unreadable = failure && !canObtain && failure !== "closed";
  const stateTitle = useId();
  const stateDetail = useId();
  const stateKey = visible ? "reading" : (failure ?? state.status);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Only a changed stage can move focus. Network changes and progress leave it in place.
  useLayoutEffect(() => {
    const area = content.current;
    if (!area?.closest("dialog[open]") || !followsContent.current) return;
    area
      .querySelector<HTMLElement>("[data-pdf-focus]")
      ?.focus({ preventScroll: true });
  }, [stateKey]);
  const percent =
    receiving && state.totalBytes !== null && state.totalBytes > 0n
      ? Math.min(100, Number((100n * state.writtenBytes) / state.totalBytes))
      : undefined;
  let title: string = text.preparing;
  let detail: string | undefined;
  if (unreadable) {
    title = text.unreadable;
    detail = failure === "missing" ? text.selectAgain : text[failure];
    if (failure === "invalid" && hasAction)
      detail += ` ${save ? text.saveDamaged : text.openDamaged}`;
  } else if (receiving) {
    title = state.status === "receiving" ? text.fetching : text.cancelling;
    if (state.totalBytes !== null)
      detail =
        attachmentSize(Number(state.totalBytes), language) +
        (percent === undefined ? "" : ` · ${percent} %`);
  } else if (canObtain) {
    title =
      state.status === "failed"
        ? text.failed
        : state.status === "cancelled"
          ? text.cancelled
          : state.status === "busy"
            ? text.busy
            : text.missing;
    if (state.status === "failed")
      detail = disabled(state.error) ? text.disabled : text.interrupted;
    else if (title === text.missing)
      detail = online ? text.available : text.offline;
  }
  const recoveryActions = (
    <>
      {canObtain && (
        <button
          className={
            inlineErrorAt ? "panel-state__action" : "pdf-state-action pdf-fetch"
          }
          type="button"
          data-pdf-focus
          aria-disabled={!online || undefined}
          aria-describedby={detail ? stateDetail : undefined}
          onClick={() => {
            if (online) {
              inlineErrorAt?.focus({ preventScroll: true });
              obtain();
            }
          }}
        >
          {canRetry ? text.retry : text.download}
        </button>
      )}
      {unreadable && (
        <>
          {systemButton(true)}
          {failure === "storage" && (
            <button
              className={inlineErrorAt ? "panel-state__action" : undefined}
              type="button"
              onClick={() => {
                inlineErrorAt?.focus({ preventScroll: true });
                setAttempt((v) => v + 1);
              }}
            >
              {text.retry}
            </button>
          )}
        </>
      )}
    </>
  );
  if (inlineErrorAt?.parentElement && (unreadable || canObtain)) {
    return createPortal(
      <FileOpenError
        ref={inlineStatusRef}
        closeLabel={text.close}
        onClose={() => {
          inlineErrorAt.focus({ preventScroll: true });
          close();
        }}
        message={
          <>
            <span id={stateTitle}>{title}</span>
            {detail && (
              <span className="file-open-detail" id={stateDetail}>
                {detail}
              </span>
            )}
            {notice && <span className="file-open-detail">{text[notice]}</span>}
          </>
        }
      >
        {recoveryActions}
      </FileOpenError>,
      inlineErrorAt.parentElement,
    );
  }
  return (
    <>
      <header
        className="pdf-header"
        onFocusCapture={() => {
          followsContent.current = false;
        }}
      >
        <MediaHeader
          name={name}
          heading={heading}
          language={language}
          close={close}
          closeRef={closeButton}
          closeLabel={text.close}
          actions={
            <>
              {headerAction}
              {visible && systemButton(false)}
            </>
          }
          save={!save ? download : undefined}
        />
        <p className="pdf-meta">
          {[author, context].filter(Boolean).join(" · ")}
        </p>
      </header>
      <div
        className="pdf-content"
        ref={content}
        onFocusCapture={() => {
          followsContent.current = true;
        }}
      >
        {visible ? (
          <PdfPages
            onPresent={onPresent}
            document={opened}
            openingPlace={openingPlace}
            fileId={fileId}
            name={name}
            places={places}
            language={language}
            fail={failedPage}
          />
        ) : (
          // biome-ignore lint/a11y/useSemanticElements: This group describes the document state, independent of form controls.
          <div
            className="pdf-state"
            data-unreadable={unreadable || undefined}
            data-pdf-focus={
              (!receiving && !canObtain && !(unreadable && hasAction)) ||
              undefined
            }
            tabIndex={-1}
            role="group"
            aria-labelledby={stateTitle}
            aria-describedby={detail ? stateDetail : undefined}
          >
            <DraftFileIcon name={unreadable ? "failure" : "document"} />
            <h3 id={stateTitle}>{title}</h3>
            {detail && <p id={stateDetail}>{detail}</p>}
            {receiving && (
              <>
                <progress
                  aria-labelledby={stateTitle}
                  value={percent}
                  max={100}
                />
                <button
                  type="button"
                  data-pdf-focus
                  className="pdf-state-action"
                  aria-label={text.cancelNamed(name)}
                  aria-describedby={detail ? stateDetail : undefined}
                  aria-disabled={state.status === "cancelling" || undefined}
                  onClick={() => {
                    if (state.status === "receiving")
                      subscriber.current?.cancel();
                  }}
                >
                  {text.cancel}
                </button>
              </>
            )}
            {recoveryActions}
          </div>
        )}
        <span className="pdf-accessible" role="status">
          {visible ? (downloaded ? text.received(opened.pages) : "") : title}
        </span>
      </div>
      {notice && (
        <p className="pdf-notice" role="status">
          {text[notice]}
        </p>
      )}
    </>
  );
}

export async function saveObservedPdf(
  connection: ReaderConnection,
  fileId: string,
  online: boolean,
  signal: AbortSignal,
  download: (signal: AbortSignal) => Promise<unknown>,
) {
  signal.throwIfAborted();
  let observer: ReturnType<ReaderConnection["observeOriginal"]> | undefined;
  let cancel: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      let attempted = false;
      cancel = () => reject("cancelled");
      signal.addEventListener("abort", cancel, { once: true });
      observer = connection.observeOriginal(fileId, (original) => {
        switch (original.status) {
          case "ready":
            resolve();
            break;
          case "checking":
            break;
          case "receiving":
            attempted = true;
            break;
          case "missing":
          case "busy":
          case "failed":
          case "cancelled":
            if (online && !attempted) {
              attempted = true;
              // Initial notification can run before observeOriginal returns.
              queueMicrotask(() => {
                if (!signal.aborted) observer?.start("whileObserved");
              });
            } else reject(original.status);
            break;
          default:
            reject(original.status);
        }
      });
    });
    signal.throwIfAborted();
    return await download(signal);
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
    observer?.close();
  }
}
