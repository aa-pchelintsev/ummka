import { invoke } from "@tauri-apps/api/core";
import {
  type CSSProperties,
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isAndroid } from "../build-platform.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import { withAbortSignals } from "../device/abort-signal.ts";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { MEDIA_OPEN_TIMEOUT_MS } from "../mattermost/message-media-operation.ts";
import { FileOpenError } from "./FileOpenError.tsx";
import { MediaDocument } from "./MediaDocument.tsx";
import {
  type GalleryStep,
  GallerySteps,
  ImageStage,
  MediaDownloads,
  MediaHeader,
  MediaMark,
  MediaSave,
} from "./MediaViewer.tsx";
import {
  PdfReader,
  type ReaderConnection,
  saveObservedPdf,
} from "./PdfReader.tsx";
import { pdfCopy } from "./pdf-copy.ts";
import type { PdfPlace } from "./pdf-layout.ts";
import {
  attachmentCopy,
  attachmentName,
  attachmentSize,
  canOpenAttachment,
  canShowPicture,
  cardFiles,
  filePreview,
  hasDetails,
  hiddenFiles,
  isReadablePdf,
  type PublishedFile,
  videoMime,
} from "./post-attachment-cards.ts";
import { ResultIcon } from "./ResultIcon.tsx";
import { useImageAddress } from "./use-image-address.ts";
import { VideoPreview } from "./VideoPreview.tsx";
import { workspaceFailure } from "./workspace-data.ts";
import "./published-attachments.css";
import "./pdf-reader.css";

type Owner = Pick<TeamWorkspace, "online" | "sessionIssue"> & {
  connection: Pick<
    TeamWorkspace["connection"],
    | "readPostFiles"
    | "draftImageFormats"
    | "canInferPublishedImagePreview"
    | "canReadImagePreviews"
    | "canReadPdf"
  > &
    ReaderConnection &
    Partial<
      Pick<
        TeamWorkspace["connection"],
        | "imageSources"
        | "lifetime"
        | "openDraftPreview"
        | "openMessageVideo"
        | "readMessageDocument"
        | "saveMessageFile"
        | "readChannelFile"
      >
    >;
};
export type FilePreviewList = { id: string; files: readonly PublishedFile[] };

type Selection = {
  previewOnly?: boolean;
  draftWorkspace?: number;
  row: string;
  fileId: string;
  button: HTMLButtonElement;
  scope: string;
  owner: Owner["connection"];
};

export function useAttachmentWindow(
  { connection, online, sessionIssue }: Owner,
  scope: string,
  roomTitle: string,
  resultFile?: string,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reading places belong to the signed workspace connection.
  const places = useMemo(() => new Map<string, PdfPlace>(), [connection]);
  const [view, setView] = useState<{
    selected: Selection;
    previous?: Selection;
  } | null>(null);
  const selected = view?.selected ?? null;
  const activeScope = useRef<
    | (Pick<Selection, "scope" | "owner"> & {
        signal: AbortSignal;
        saves: Map<string, { signal: AbortSignal; result: Promise<unknown> }>;
      })
    | null
  >(null);
  useLayoutEffect(() => {
    const pane = new AbortController();
    activeScope.current = {
      scope,
      owner: connection,
      signal: pane.signal,
      saves: new Map(),
    };
    return () => {
      pane.abort();
      activeScope.current = null;
    };
  }, [scope, connection]);
  if (selected && (selected.scope !== scope || selected.owner !== connection))
    setView(null);
  const close = useCallback(
    (row: string) =>
      setView((current) =>
        current?.selected.row === row || current?.previous?.row === row
          ? null
          : current,
      ),
    [],
  );
  const removeRow = useCallback((row: string) => {
    setView((current) => {
      if (!current || current.previous?.row === row) return null;
      if (current.selected.row !== row) return current;
      return current.previous ? { selected: current.previous } : null;
    });
  }, []);
  const finishStep = useCallback((row: string) => {
    setView((current) =>
      current?.previous && current.selected.row === row
        ? { selected: current.selected }
        : current,
    );
  }, []);
  return useMemo(
    () => ({
      connection,
      roomTitle,
      resultFile,
      places,
      online,
      sessionIssue,
      selected,
      previous: view?.previous,
      removeRow,
      finishStep,
      canOpenFile(file: PublishedFile, local = false) {
        return canOpenAttachment(file, connection, local);
      },
      stepTo(from: Selection, button: HTMLButtonElement, fileId: string) {
        setView((current) =>
          current &&
          current.selected.row !== button.id &&
          (current.selected === from || current.previous === from)
            ? {
                previous: from,
                selected: {
                  owner: connection,
                  scope,
                  row: button.id,
                  button,
                  fileId,
                  previewOnly: true,
                },
              }
            : current,
        );
      },
      backOwner: selected && {
        opener: selected.button,
        close: () => close(selected.row),
      },
      activeScope,
      saveOriginal(
        postId: string | null,
        file: PublishedFile,
        name: string,
        signal: AbortSignal,
        workspace?: number,
      ) {
        const current = activeScope.current;
        const save = connection.saveMessageFile;
        if (
          !save ||
          !current ||
          current.owner !== connection ||
          current.scope !== scope
        )
          throw "cancelled";
        const pending = current.saves.get(file.id);
        if (pending && !pending.signal.aborted) return pending.result;
        const result = withAbortSignals([signal, current.signal], (active) => {
          const download = () =>
            save(postId, file.id, name, online, active, workspace);
          return workspace === undefined &&
            isReadablePdf(file) &&
            !connection.saveCachedAttachment
            ? saveObservedPdf(connection, file.id, online, active, download)
            : download();
        }).finally(() => {
          if (current.saves.get(file.id)?.result === result)
            current.saves.delete(file.id);
        });
        current.saves.set(file.id, { signal, result });
        return result;
      },
      close,
      open(
        row: string,
        fileId: string,
        button: HTMLButtonElement,
        draftWorkspace?: number,
      ) {
        setView({
          selected: {
            row,
            fileId,
            button,
            scope,
            owner: connection,
            draftWorkspace,
          },
        });
      },
    }),
    [
      connection,
      roomTitle,
      resultFile,
      places,
      online,
      sessionIssue,
      selected,
      view?.previous,
      removeRow,
      finishStep,
      close,
      scope,
    ],
  );
}
export const AttachmentWindow = createContext<ReturnType<
  typeof useAttachmentWindow
> | null>(null);

type DetailState =
  | { kind: "loading" | "unavailable" | "failure" | "idle" | "denied" | "gone" }
  | { kind: "ready"; file: PublishedFile; postId: string | null };

function FileImage({
  file,
  variant,
  language,
  onPresent,
  preparing = false,
  authorized = true,
  compact = false,
  inlinePhoto,
  workspace,
}: {
  file: PublishedFile;
  variant: "thumbnail" | "preview";
  language: EntryLanguage;
  preparing?: boolean;
  onPresent?: (error?: boolean) => void;
  authorized?: boolean;
  compact?: boolean;
  inlinePhoto?: "single" | "grid";
  workspace?: number;
}) {
  const window = useContext(AttachmentWindow);
  const online = Boolean(window?.online && authorized);
  const [retry, setRetry] = useState(0);
  const [paintedUrl, setPaintedUrl] = useState<string>();
  const maxEdge =
    inlinePhoto === "grid"
      ? 768
      : inlinePhoto || variant === "preview"
        ? 1536
        : compact
          ? 128
          : 620;
  const canRead = workspace !== undefined || online;
  const obtain = workspace === undefined && online;
  const request = useMemo(
    () => ({
      fileId: file.id,
      variant: inlinePhoto ? ("preview" as const) : variant,
      access: obtain ? ("obtain" as const) : ("cache" as const),
      maxWidth: maxEdge,
      maxHeight: maxEdge,
    }),
    [file.id, variant, obtain, inlinePhoto, maxEdge],
  );
  const source = useMemo(
    () =>
      workspace === undefined
        ? { kind: "attachment" as const, request, retry }
        : {
            kind: "draft" as const,
            workspace,
            file: file.id,
            preview: true,
            retry,
          },
    [request, retry, workspace, file.id],
  );
  const { target, address, pendingAddress, unavailable, access, signal } =
    useImageAddress(
      window &&
        (workspace === undefined
          ? window.connection.canReadImagePreviews
          : window.connection.draftImageFormats.length)
        ? window.connection.imageSources
        : undefined,
      source,
      window?.connection.lifetime,
      Boolean(onPresent),
    );
  const [failed, setFailed] = useState<{
    source: typeof source;
    url: string;
  }>();
  // Cache-only and signed requests can issue different URLs for the same file.
  // Leave the decoded element in place until its replacement has loaded.
  useLayoutEffect(() => {
    if (access?.revision) {
      setPaintedUrl(undefined);
      if (!access.denied) setFailed(undefined);
    }
  }, [access]);
  const previous =
    !access || access.denied || window?.connection.lifetime?.aborted
      ? undefined
      : paintedUrl;
  const [paintedReader, setPaintedReader] = useState<AbortSignal>();
  // Keep the existing img loading, hidden, until it either fails or a fresh
  // native decision replaces it. A granted URL is not a painted frame.
  const checkingAccess = obtain && (!signal || paintedReader !== signal);
  const failedRequest =
    (access?.denied && !checkingAccess) ||
    unavailable ||
    (failed?.source === source && failed.url === pendingAddress?.url) ||
    Boolean(onPresent && !window?.connection.imageSources);
  const retainOfflineFrame = !obtain && Boolean(previous);
  const failedPreview = failedRequest && !retainOfflineFrame;
  useLayoutEffect(() => {
    if (failedPreview) onPresent?.(true);
  }, [failedPreview, onPresent]);
  const incoming = failedRequest
    ? undefined
    : (address ?? (checkingAccess ? pendingAddress : undefined))?.url;
  const tile = compact && !inlinePhoto && variant === "thumbnail";
  const imageUrls =
    previous && previous !== incoming ? [previous, incoming] : [incoming];
  const text = attachmentCopy[language];
  const knownSize = Boolean(file.width && file.height);
  const width = (knownSize && file.width) || 310;
  const height = (knownSize && file.height) || 156;
  const thumbnailWidth = Math.min(width, 310, (156 * width) / height);
  return (
    <span
      ref={target}
      className={`file-image-${variant}`}
      data-tile={tile || undefined}
      style={
        variant === "thumbnail" && !compact
          ? { width: thumbnailWidth, height: (thumbnailWidth * height) / width }
          : undefined
      }
    >
      {tile && (!incoming || incoming !== paintedUrl) && (
        <ResultIcon name="image" />
      )}
      {!failedPreview &&
        imageUrls.map(
          (url) =>
            url && (
              <img
                key={url}
                draggable={false}
                alt=""
                hidden={access?.denied || Boolean(previous && previous !== url)}
                src={url}
                onLoad={() => {
                  if (access?.denied) return;
                  if (url === incoming) setPaintedReader(signal);
                  if (url === incoming) onPresent?.();
                  if (
                    (tile ||
                      (variant === "preview" && workspace === undefined)) &&
                    url === incoming
                  )
                    setPaintedUrl(url);
                }}
                onError={async () => {
                  if (preparing && obtain && pendingAddress && signal) {
                    const result = await pendingAddress
                      .result(signal)
                      .catch(() => null);
                    if (signal.aborted || result?.withdrawn) return;
                  }
                  if (!retainOfflineFrame || url === previous)
                    setPaintedUrl(undefined);
                  setFailed({ source, url });
                }}
              />
            ),
        )}
      {inlinePhoto && failedPreview && <span role="status">{file.name}</span>}
      {variant === "preview" && failedPreview && (
        <span className="attachment-status">
          <span role="status">
            {canRead ? text.previewFailure : text.previewOffline}
          </span>
          {canRead && !compact && (
            <button
              type="button"
              onClick={() => {
                setPaintedUrl(undefined);
                setRetry((count) => count + 1);
              }}
            >
              {text.retry}
            </button>
          )}
        </span>
      )}
    </span>
  );
}

function handlePreviewArrow(event: KeyboardEvent<HTMLDialogElement>) {
  const { key, target, currentTarget: dialog } = event;
  if (
    (key !== "ArrowLeft" && key !== "ArrowRight") ||
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !(target instanceof Element) ||
    target.closest("dialog") !== dialog ||
    target.closest("video, input, textarea, select, [role=slider]") ||
    (target instanceof HTMLElement && target.isContentEditable)
  )
    return;
  const step = dialog.querySelector<HTMLButtonElement>(
    `button[aria-keyshortcuts="${key}"]`,
  );
  if (!step) return;
  // A focused document keeps native panning when its content is wider than its viewport.
  for (
    let node: Element | null = target;
    node && node !== dialog;
    node = node.parentElement
  ) {
    if (
      node.scrollWidth > node.clientWidth &&
      ["auto", "scroll"].includes(getComputedStyle(node).overflowX)
    )
      return;
  }
  event.preventDefault();
  event.stopPropagation();
  step.click();
}

export function AttachmentPreview({
  postId,
  previewContext,
  waitForContent = false,
  cacheDenied = false,
  workspace,
  read,
  showMessage,
  file,
  authorName,
  fallback,
  language,
  selection,
  step,
  fileNavigation,
  window,
}: {
  postId?: string | null;
  previewContext?: string;
  waitForContent?: boolean;
  cacheDenied?: boolean;
  workspace?: number;
  read: (
    signal: AbortSignal,
  ) => Promise<{ file: PublishedFile; postId: string | null } | null>;
  showMessage?: (postId: string, button: HTMLButtonElement) => void;
  file: PublishedFile & { postId?: string | null };
  authorName?: string;
  fallback: string;
  language: EntryLanguage;
  selection: Selection;
  step?: GalleryStep;
  fileNavigation?: ReactNode;
  window: ReturnType<typeof useAttachmentWindow>;
}) {
  const text = attachmentCopy[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const [inlineStatus, setInlineStatus] = useState<HTMLDivElement | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusNewClose = useCallback((button: HTMLButtonElement | null) => {
    closeButton.current = button;
    if (
      button &&
      dialog.current?.open &&
      document.activeElement === document.body
    )
      button.focus({ preventScroll: true });
  }, []);
  const heading = useId();
  const [attempt, setAttempt] = useState(window.online ? 1 : 0);
  const [state, setState] = useState<DetailState>({ kind: "loading" });
  const { online, activeScope } = window;
  const known = postId !== undefined && hasDetails(file);
  const [cachedDescriptor, setCachedDescriptor] = useState<{
    file: PublishedFile;
    postId: string | null;
  } | null>(null);
  const [cachedAccessRevoked, setCachedAccessRevoked] = useState(false);
  const descriptorRequest = useRef<AbortController | null>(null);
  const load = useEffectEvent(read);
  const failedSession = useEffectEvent((issue: "session" | "unauthorized") =>
    window.sessionIssue(issue),
  );
  if (!online && attempt) setAttempt(0);
  if (
    !online &&
    !known &&
    state.kind === "ready" &&
    filePreview(state.file, window.connection, workspace !== undefined)
  ) {
    setCachedDescriptor(state);
    setState({ kind: "loading" });
  } else if (
    !online &&
    !known &&
    !cachedDescriptor &&
    !cacheDenied &&
    !cachedAccessRevoked &&
    (state.kind === "loading" || state.kind === "failure") &&
    !file.archived &&
    (canShowPicture(file, window.connection, workspace !== undefined) ||
      (file.postId && videoMime(file)))
  ) {
    setCachedDescriptor({ file, postId: file.postId ?? null });
  }
  useEffect(() => {
    if (known || (!attempt && !cachedDescriptor) || !online) return;
    const request = new AbortController();
    descriptorRequest.current = request;
    setState({ kind: "loading" });
    void load(request.signal).then(
      (found) => {
        if (request.signal.aborted) return;
        const authorized = found && hasDetails(found.file);
        setCachedAccessRevoked(!authorized);
        setState(
          authorized ? { kind: "ready", ...found } : { kind: "unavailable" },
        );
      },
      (error) => {
        if (request.signal.aborted) return;
        const cause = workspaceFailure(error, "network");
        if (cause === "session" || cause === "unauthorized")
          failedSession(cause);
        if (
          cause === "forbidden" ||
          cause === "session" ||
          cause === "unauthorized"
        )
          setCachedAccessRevoked(true);
        setState({
          kind:
            cause === "forbidden"
              ? error instanceof ResponseError && error.response.status === 404
                ? "gone"
                : "denied"
              : cause === "session" || cause === "unauthorized"
                ? "unavailable"
                : "failure",
        });
      },
    );
    return () => {
      descriptorRequest.current = null;
      request.abort();
    };
  }, [known, attempt, online, cachedDescriptor]);
  const heldDescriptor =
    !cacheDenied &&
    !cachedAccessRevoked &&
    (state.kind === "loading" || state.kind === "failure")
      ? cachedDescriptor
      : null;
  const checkingAccess = online && !!heldDescriptor;
  const descriptor =
    !cacheDenied && state.kind === "ready" ? state : heldDescriptor;
  const displayed = known ? file : descriptor?.file;
  const name = displayed?.name?.trim() || fallback;
  const inThread = Boolean(selection.button.closest(".thread-feed"));
  const status = !online
    ? cacheDenied
      ? "denied"
      : "offline"
    : !attempt && !cachedDescriptor
      ? state.kind === "idle"
        ? "idle"
        : "ready"
      : state.kind;
  const kind =
    displayed &&
    filePreview(displayed, window.connection, workspace !== undefined);
  const pdf = kind === "pdf";
  const picture = kind === "picture";
  const video = kind === "video" && displayed && videoMime(displayed);
  const [fullscreen, setFullscreen] = useState(false);
  const immersiveVideo =
    isAndroid && !!video && fullscreen && selection === window.selected;
  useEffect(() => {
    if (!immersiveVideo) return;
    let active = true;
    const setBars = (fullscreen: boolean) =>
      invoke("plugin:system-bars|set_video_fullscreen", { fullscreen });
    void setBars(true).catch(() => {
      if (active) setFullscreen(false);
    });
    return () => {
      active = false;
      void setBars(false).catch(console.error);
    };
  }, [immersiveVideo]);
  const format = kind === "md" || kind === "csv" ? kind : undefined;
  const readDocument = window.connection.readMessageDocument;
  const [raw, setRaw] = useState(false);
  const saveFile = window.connection.saveMessageFile;
  const resolvedPost = postId ?? descriptor?.postId ?? null;
  const save =
    displayed && !displayed.archived && !checkingAccess && saveFile
      ? (signal: AbortSignal) =>
          window.saveOriginal(resolvedPost, displayed, name, signal, workspace)
      : undefined;
  const context =
    previewContext ??
    (inThread ? `${text.inThread} ${window.roomTitle}` : window.roomTitle);
  const preview = !!kind;
  const [opening, setOpening] = useState<"pending" | "ready" | "failed">(
    "pending",
  );
  const markPresentable = useCallback((error = false) => {
    setOpening((state) =>
      state === "ready" ? state : error ? "failed" : "ready",
    );
  }, []);
  const [openingDeadline, setOpeningDeadline] = useState(
    () => Date.now() + MEDIA_OPEN_TIMEOUT_MS,
  );
  const waitingForFile =
    waitForContent &&
    selection === window.selected &&
    opening === "pending" &&
    ((!displayed && status === "loading") || picture);
  const expireOpening = useEffectEvent(() => {
    if (picture) {
      setOpening("failed");
      return;
    }
    descriptorRequest.current?.abort();
    setState({ kind: "failure" });
  });
  // The Files deadline includes metadata lookup and the first presentable frame.
  useEffect(() => {
    if (!waitingForFile) return;
    const timer = setTimeout(
      expireOpening,
      Math.max(0, openingDeadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [waitingForFile, openingDeadline]);
  const onPresent = waitForContent ? markPresentable : undefined;
  const showViewer = preview && (!waitForContent || opening === "ready");
  const previousRow = window.previous?.row;
  const finishStep = window.finishStep;
  useLayoutEffect(() => {
    if (
      previousRow &&
      previousRow !== selection.row &&
      (showViewer || inlineStatus)
    )
      finishStep(selection.row);
  }, [previousRow, selection.row, showViewer, inlineStatus, finishStep]);
  useLayoutEffect(() => {
    if (selection.previewOnly && !previousRow)
      inlineStatus?.querySelector<HTMLButtonElement>("button:enabled")?.focus();
  }, [selection.previewOnly, previousRow, inlineStatus]);
  const closeSelection = window.close;
  useLayoutEffect(() => {
    if (!waitForContent || showViewer) return;
    function focused(event: FocusEvent) {
      const owner =
        event.target instanceof Element
          ? event.target.closest("dialog[open]")
          : null;
      if (
        owner &&
        owner !== dialog.current &&
        !(
          previousRow &&
          owner.getAttribute("data-file-preview-row") === previousRow
        ) &&
        !owner.contains(selection.button)
      ) {
        closeSelection(selection.row);
      }
    }
    document.addEventListener("focusin", focused);
    return () => document.removeEventListener("focusin", focused);
  }, [waitForContent, showViewer, selection, closeSelection, previousRow]);
  const canSave = useContext(MediaDownloads);
  const [downloadError, setDownloadError] = useState(false);
  const [downloadAttempt, retryDownload] = useState<number | null>(
    canSave ? 0 : null,
  );
  if (!canSave && downloadAttempt !== null) retryDownload(null);
  const autoSave = useEffectEvent(async (signal: AbortSignal) => {
    try {
      if (!canSave || !save || (await save(signal)) === "missing")
        throw new Error("Missing file");
      if (!signal.aborted) window.close(selection.row);
    } catch (error) {
      if (!signal.aborted) {
        if (error === "cancelled") window.close(selection.row);
        else setDownloadError(true);
      }
    }
  });
  const downloadOnly = Boolean(
    !selection.previewOnly &&
      !preview &&
      displayed &&
      !displayed.archived &&
      save,
  );
  useEffect(() => {
    // A retry starts a new native save after the previous attempt failed.
    if (!downloadOnly || !canSave || downloadAttempt === null) return;
    const pending = new AbortController();
    queueMicrotask(() => {
      if (!pending.signal.aborted) void autoSave(pending.signal);
    });
    return () => pending.abort();
  }, [canSave, downloadOnly, downloadAttempt]);
  const silentPending =
    waitForContent &&
    !preview &&
    ((!displayed && status === "loading") ||
      (downloadOnly && canSave && downloadAttempt !== null && !downloadError));
  useLayoutEffect(() => {
    const modal = showViewer ? dialog.current : null;
    const surface = modal ?? inlineStatus;
    if (!surface) return;

    const button = selection.button;
    const article = button.closest<HTMLElement>("[data-post-id]");
    const pane =
      article?.closest<HTMLElement>(".timeline-scroll") ??
      button.closest<HTMLElement>(".search-result-list") ??
      button.closest<HTMLElement>(
        "[data-channel-files], .draft-attachments, li",
      );
    const previousFocus = document.activeElement;
    if (modal) {
      modal.showModal();
      (
        modal.querySelector<HTMLElement>("[data-pdf-focus]") ??
        closeButton.current
      )?.focus({ preventScroll: true });
    }
    // A signed refresh or retry can remove the focused action while the
    // viewer stays mounted. Preserve focus only when that action disappears.
    let focused = surface?.contains(document.activeElement)
      ? document.activeElement
      : null;
    const rememberFocus = (event: Event) => {
      focused = event.target instanceof Element ? event.target : null;
    };
    const controls = new MutationObserver(() => {
      if (!focused || surface?.contains(focused)) return;
      focused = null;
      if (document.activeElement === document.body && surface?.isConnected)
        closeButton.current?.focus({ preventScroll: true });
    });
    if (surface) {
      surface.addEventListener("focusin", rememberFocus);
      controls.observe(surface, { subtree: true, childList: true });
    }
    return () => {
      controls.disconnect();
      surface?.removeEventListener("focusin", rememberFocus);
      const ownedFocus =
        surface?.contains(document.activeElement) ||
        (!modal && button === document.activeElement) ||
        document.activeElement === document.body;
      modal?.close();
      if (!ownedFocus) return;
      queueMicrotask(() => {
        if (
          activeScope.current?.scope !== selection.scope ||
          activeScope.current?.owner !== selection.owner ||
          (!pane?.isConnected && !button.isConnected) ||
          (document.activeElement !== document.body &&
            document.activeElement !== previousFocus &&
            document.activeElement !== article &&
            document.activeElement !== button)
        )
          return;
        const row = article?.isConnected
          ? article
          : postId
            ? pane?.querySelector<HTMLElement>(
                `[data-post-id="${CSS.escape(postId)}"]`,
              )
            : null;
        const target = button.isConnected
          ? button
          : (row?.querySelector<HTMLButtonElement>(
              `[data-file-id="${CSS.escape(selection.fileId)}"]`,
            ) ?? row);
        if (target && target === row && !target.hasAttribute("tabindex"))
          target.tabIndex = -1;
        if (target?.getClientRects().length) {
          target.focus({ preventScroll: true });
          if (selection.previewOnly)
            target.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      });
    };
  }, [selection, postId, activeScope, showViewer, inlineStatus]);
  const jumpLabel = language === "ru" ? "К сообщению" : "Go to message";
  const jump = state.kind === "ready" && state.postId && showMessage && (
    <button
      className="media-action"
      aria-label={jumpLabel}
      data-tooltip={jumpLabel}
      type="button"
      onClick={() => {
        if (!state.postId) return;
        if (dialog.current) dialog.current.returnValue = "navigate";
        window.close(selection.row);
        showMessage(state.postId, selection.button);
      }}
    >
      <MediaMark icon="message" />
    </button>
  );
  const refreshFailure =
    checkingAccess && state.kind === "failure" ? (
      <span className="attachment-status">
        <span role="status">{text.failure}</span>
        <button type="button" onClick={() => setAttempt((n) => n + 1)}>
          {text.retry}
        </button>
      </span>
    ) : null;
  const headerActions = (
    <>
      {fileNavigation}
      {picture ? jump : (refreshFailure ?? jump)}
    </>
  );
  if (silentPending) return null;
  if (!preview || opening === "failed") {
    const canRetryPreview = online || !!video;
    const message =
      opening === "failed"
        ? canRetryPreview
          ? text.previewFailure
          : text.previewOffline
        : !displayed
          ? waitForContent && status === "failure"
            ? text.openFailure
            : text[status === "loading" ? "pending" : status]
          : displayed.archived
            ? text.archived
            : !canSave
              ? !online
                ? language === "ru"
                  ? "Чтобы скачать файл, подключитесь к сети"
                  : "Connect to download the file"
                : language === "ru"
                  ? "Скачивание запрещено сервером"
                  : "Downloads are disabled by the server"
              : downloadError
                ? language === "ru"
                  ? "Не удалось скачать файл"
                  : "Couldn’t download the file"
                : downloadOnly && downloadAttempt === null
                  ? null
                  : downloadOnly
                    ? language === "ru"
                      ? "Сохраняем файл…"
                      : "Saving file…"
                    : text.previewFailure;
    const actions = (
      <>
        {opening === "failed" && canRetryPreview && (
          <button
            className={waitForContent ? "panel-state__action" : undefined}
            type="button"
            onClick={() => {
              selection.button.focus({ preventScroll: true });
              setOpeningDeadline(Date.now() + MEDIA_OPEN_TIMEOUT_MS);
              setOpening("pending");
            }}
          >
            {text.retry}
          </button>
        )}
        {!displayed &&
          ["ready", "offline", "failure", "idle"].includes(status) && (
            <button
              className={waitForContent ? "panel-state__action" : undefined}
              type="button"
              disabled={!online}
              onClick={() => {
                if (waitForContent)
                  selection.button.focus({ preventScroll: true });
                setOpeningDeadline(Date.now() + MEDIA_OPEN_TIMEOUT_MS);
                setAttempt((n) => n + 1);
              }}
            >
              {status === "failure" ? text.retry : text.load}
            </button>
          )}
        {!displayed && status === "loading" && (
          <button
            className={waitForContent ? "panel-state__action" : undefined}
            type="button"
            onClick={() => {
              setState({ kind: "idle" });
              setAttempt(0);
            }}
          >
            {text.cancel}
          </button>
        )}
        {downloadOnly &&
          canSave &&
          (downloadError || downloadAttempt === null) && (
            <button
              className={waitForContent ? "panel-state__action" : undefined}
              type="button"
              onClick={() => {
                if (waitForContent)
                  selection.button.focus({ preventScroll: true });
                setDownloadError(false);
                retryDownload((n) => (n ?? 0) + 1);
              }}
            >
              {downloadAttempt === null
                ? language === "ru"
                  ? "Скачать"
                  : "Download"
                : text.retry}
            </button>
          )}
        {opening === "failed" && (video || picture) && save && (
          <MediaSave name={name} language={language} save={save} />
        )}
        {jump}
      </>
    );
    const close = () => window.close(selection.row);
    if (waitForContent)
      return (
        <FileOpenError
          ref={setInlineStatus}
          message={message}
          closeLabel={text.close}
          onClose={close}
        >
          {actions}
        </FileOpenError>
      );
    return (
      <div ref={setInlineStatus} className="attachment-status" role="status">
        <span>{message}</span>
        {actions}
        <button ref={closeButton} type="button" onClick={close}>
          {text.close}
        </button>
      </div>
    );
  }
  return createPortal(
    <WindowDialog
      presentation="screen"
      coversViewport={showViewer}
      data-preparing={(!showViewer && (pdf || video)) || undefined}
      inert={!showViewer || undefined}
      ref={dialog}
      className={
        pdf
          ? "pdf-reader media-viewer"
          : picture || video
            ? "media-viewer media-gallery"
            : "media-viewer"
      }
      aria-labelledby={heading}
      data-file-preview-row={selection.row}
      data-video-fullscreen={immersiveVideo || undefined}
      onKeyDown={immersiveVideo ? undefined : handlePreviewArrow}
      onCancel={(e) => {
        e.preventDefault();
        if (immersiveVideo) setFullscreen(false);
        else window.close(selection.row);
      }}
    >
      {picture || video ? (
        <>
          <MediaHeader
            actions={headerActions}
            name={name}
            heading={heading}
            language={language}
            close={() => window.close(selection.row)}
            closeRef={focusNewClose}
            save={save}
          >
            {step && (
              <small className="media-counter" aria-live="polite">
                {step.index + 1} / {step.count}
              </small>
            )}
          </MediaHeader>
          {video && window.connection.openMessageVideo ? (
            <>
              <VideoPreview
                openingDeadline={waitForContent ? openingDeadline : undefined}
                closeButton={closeButton}
                save={save}
                key={displayed.id}
                name={name}
                fileId={displayed.id}
                postId={resolvedPost}
                mime={video}
                online={workspace === undefined && online && !heldDescriptor}
                workspace={workspace}
                open={window.connection.openMessageVideo}
                fullscreen={immersiveVideo}
                setFullscreen={setFullscreen}
                active={selection === window.selected}
                onPresent={onPresent}
                language={language}
                close={() => window.close(selection.row)}
              />
              <GallerySteps step={step} language={language} />
            </>
          ) : (
            <ImageStage
              step={step}
              language={language}
              close={() => window.close(selection.row)}
            >
              {refreshFailure ?? (
                <FileImage
                  key={displayed.id}
                  file={displayed}
                  variant="preview"
                  language={language}
                  workspace={workspace}
                  preparing={waitForContent && opening === "pending"}
                  onPresent={onPresent}
                  authorized={!heldDescriptor}
                />
              )}
            </ImageStage>
          )}
        </>
      ) : format && readDocument ? (
        <>
          <MediaHeader
            actions={headerActions}
            hasModes
            heading={heading}
            name={name}
            language={language}
            close={() => window.close(selection.row)}
            closeRef={focusNewClose}
            save={save}
          >
            <div className="media-modes">
              <button
                type="button"
                aria-pressed={!raw}
                onClick={() => setRaw(false)}
              >
                {format === "csv"
                  ? language === "ru"
                    ? "Таблица"
                    : "Table"
                  : language === "ru"
                    ? "Документ"
                    : "Document"}
              </button>
              <button
                type="button"
                aria-pressed={raw}
                onClick={() => setRaw(true)}
              >
                {language === "ru" ? "Исходник" : "Source"}
              </button>
            </div>
          </MediaHeader>
          <MediaDocument
            name={name}
            onPresent={onPresent}
            signedDescriptor={!known}
            workspace={workspace}
            read={readDocument}
            postId={resolvedPost}
            fileId={file.id}
            online={online && !heldDescriptor}
            language={language}
            raw={raw}
            format={format}
          />
        </>
      ) : pdf ? (
        <PdfReader
          inlineStatusRef={setInlineStatus}
          inlineErrorAt={
            waitForContent && !showViewer ? selection.button : undefined
          }
          onPresent={onPresent}
          workspace={workspace}
          headerAction={headerActions}
          checkingAccess={checkingAccess}
          download={save}
          connection={window.connection}
          online={online && !heldDescriptor}
          places={window.places}
          fileId={file.id}
          postId={resolvedPost}
          name={name}
          author={authorName ?? ""}
          context={context}
          language={language}
          heading={heading}
          closeButton={focusNewClose}
          close={() => window.close(selection.row)}
        />
      ) : null}
    </WindowDialog>,
    document.body,
  );
}

export function PublishedAttachments({
  post,
  authorName,
  language,
}: {
  post: LocalPost;
  authorName: string;
  language: EntryLanguage;
}) {
  const canDownload = useContext(MediaDownloads);
  const window = useContext(AttachmentWindow);
  const row = useId();
  const observation = post.attachments;
  const files = useMemo(
    () => (observation ? cardFiles(observation) : []),
    [observation],
  );
  const text = attachmentCopy[language];
  const selected = window?.selected?.row === row ? window.selected : null;
  const file = selected && files.find((entry) => entry.id === selected.fileId);
  const close = window?.close;
  useLayoutEffect(() => () => close?.(row), [close, row]);
  useLayoutEffect(() => {
    if (selected && (!file || observation?.redactedFileCount)) close?.(row);
  }, [selected, file, observation?.redactedFileCount, close, row]);
  if (observation?.redactedFileCount)
    return (
      <p className="attachment-hidden">
        {hiddenFiles(observation.redactedFileCount, language)}
      </p>
    );
  if (!files.length || !window) return null;
  const pictures = files.filter((item) =>
    canShowPicture(item, window.connection),
  );
  const onlyPictures = pictures.length === files.length;
  const gallery = onlyPictures && files.length > 1;
  const visible = gallery ? files.slice(0, 4) : files;
  if (gallery && window.resultFile) {
    const addressed = files.findIndex(
      (entry) => entry.id === window.resultFile,
    );
    if (addressed >= visible.length)
      visible[visible.length - 1] = files[addressed];
  }
  const media = files.filter((entry) => {
    const kind = filePreview(entry, window.connection);
    return kind === "picture" || kind === "video";
  });
  const index = file ? media.indexOf(file) : -1;
  const step =
    selected && index >= 0 && media.length > 1
      ? {
          index,
          mixedMedia: media.length > pictures.length,
          count: media.length,
          previous:
            index > 0
              ? () => window.open(row, media[index - 1].id, selected.button)
              : undefined,
          next:
            index < media.length - 1
              ? () => window.open(row, media[index + 1].id, selected.button)
              : undefined,
        }
      : undefined;
  const saveFile = window.connection.saveMessageFile;
  return (
    <>
      <ul
        data-three-photos={(gallery && files.length === 3) || undefined}
        className={`post-files ${gallery ? "media-grid" : onlyPictures ? "single-picture" : "media-tiles"}`}
      >
        {visible.map((item, i) => {
          const name = attachmentName(item, i + 1, language);
          const save =
            saveFile && hasDetails(item) && !item.archived
              ? (signal: AbortSignal) =>
                  window.saveOriginal(post.id, item, name, signal)
              : undefined;
          const width = item.width && item.height ? item.width : 310;
          const height = item.width && item.height ? item.height : 156;
          const photoSize = gallery
            ? undefined
            : ({
                width: Math.min(width, (320 * width) / height),
                "--photo-height": (100 * height) / width + "%",
                "--image-height-limit": `${Math.min(height, 320)}px`,
              } as CSSProperties);
          const downloadOnly =
            canDownload && save && !filePreview(item, window.connection);
          const tile = (activate?: () => void, disabled = false) => (
            <AttachmentButton
              compact
              item={item}
              index={i}
              language={language}
              addressed={window.resultFile === item.id}
              offlineOwner={window.online ? undefined : window.connection}
              open={(button) => window.open(row, item.id, button)}
              download={activate}
              disabled={disabled}
            />
          );
          return (
            <li key={item.id}>
              {onlyPictures ? (
                <button
                  className="media-photo"
                  style={photoSize}
                  data-sized-photo={photoSize ? true : undefined}
                  type="button"
                  data-file-id={item.id}
                  data-navigation-file={
                    window.resultFile === item.id || undefined
                  }
                  aria-label={[
                    `${text.open} ${name}`,
                    item.size !== undefined &&
                      attachmentSize(item.size, language),
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  onClick={(e) => window.open(row, item.id, e.currentTarget)}
                >
                  <FileImage
                    file={item}
                    language={language}
                    compact
                    inlinePhoto={gallery ? "grid" : "single"}
                    variant="thumbnail"
                  />
                  {gallery && i === 3 && files.length > 4 && (
                    <span className="media-more">+{files.length - 4}</span>
                  )}
                </button>
              ) : (
                <>
                  {!downloadOnly && tile()}
                  {save && (
                    <MediaSave
                      save={save}
                      language={language}
                      name={name}
                      tile={downloadOnly ? tile : undefined}
                    />
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {selected && file && (
        <AttachmentPreview
          key={file.id}
          step={step}
          postId={post.id}
          read={async (signal) => {
            const files = await window.connection.readPostFiles(
              post.channelId,
              post.id,
              signal,
            );
            const found = files.find((f) => f.id === file.id);
            return found ? { file: found, postId: post.id } : null;
          }}
          file={file}
          authorName={authorName}
          fallback={`${text.file} ${files.indexOf(file) + 1}`}
          language={language}
          selection={selected}
          window={window}
        />
      )}
    </>
  );
}

function AttachmentButton({
  buttonId,
  item,
  index,
  language,
  addressed,
  offlineOwner,
  compact = false,
  download,
  disabled,
  open,
}: {
  buttonId?: string;
  item: PublishedFile;
  index: number;
  language: EntryLanguage;
  addressed?: boolean;
  offlineOwner?: ReaderConnection;
  compact?: boolean;
  download?: () => void;
  disabled?: boolean;
  open: (button: HTMLButtonElement) => void;
}) {
  const text = attachmentCopy[language];
  const name = attachmentName(item, index + 1, language);
  const [missing, setMissing] = useState<ReaderConnection>();
  const pane = useContext(AttachmentWindow);
  const thumbnail = compact
    ? Boolean(pane && canShowPicture(item, pane.connection))
    : !item.archived && item.hasPreviewImage;
  const pdf = pane?.connection.canReadPdf && isReadablePdf(item);
  useEffect(() => {
    if (!offlineOwner || !pdf) return;
    try {
      return offlineOwner.observeOriginal(item.id, (state) =>
        setMissing(state.status === "missing" ? offlineOwner : undefined),
      ).close;
    } catch {
      setMissing(undefined);
    }
  }, [item.id, offlineOwner, pdf]);
  const cue =
    pdf && missing && missing === offlineOwner
      ? pdfCopy[language].offlineCard
      : null;
  return (
    <button
      type="button"
      id={buttonId}
      disabled={disabled || (pane != null && !pane.canOpenFile(item))}
      className="post-file"
      data-tooltip={compact ? name : undefined}
      data-tooltip-overflow={compact ? ".post-file-name" : undefined}
      data-thumbnail={thumbnail || undefined}
      data-file-id={item.id}
      data-navigation-file={addressed || undefined}
      data-unnamed={!hasDetails(item) || undefined}
      aria-label={[
        `${download ? (language === "ru" ? "Скачать" : "Download") : text.open} ${item.name?.trim() || index + 1}`,
        item.size !== undefined && attachmentSize(item.size, language),
        !hasDetails(item) && text.onServer,
        item.archived && text.archived,
        cue,
      ]
        .filter(Boolean)
        .join(", ")}
      onClick={(event) => (download ? download() : open(event.currentTarget))}
    >
      {thumbnail && (
        <FileImage
          file={item}
          variant="thumbnail"
          language={language}
          compact={compact}
        />
      )}
      {(!compact || !thumbnail) && (
        <svg
          aria-hidden="true"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          {item.mimeType?.startsWith("image/") ? (
            <>
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <circle cx="8" cy="9" r="1" />
              <path d="m4 17 5-5 3 3 3-4 5 6" />
            </>
          ) : (
            <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5M8 13h8M8 17h5" />
          )}
        </svg>
      )}
      <span className="post-file-label">
        <bdi className="post-file-name">{name}</bdi>
        {item.size !== undefined && (
          <small>
            {compact && item.extension && item.extension.toUpperCase() + " · "}
            {attachmentSize(item.size, language)}
          </small>
        )}
        {!hasDetails(item) && <small>{text.onServer}</small>}
        {item.archived && <small>{text.archived}</small>}
        {cue && <small>{cue}</small>}
      </span>
    </button>
  );
}

export function ChannelFileCard({
  file,
  list,
  index,
  beforeOpen,
  language,
  read,
  showMessage,
}: {
  file: PublishedFile;
  list?: FilePreviewList;
  index: number;
  beforeOpen?: () => void;
  language: EntryLanguage;
  read: (
    signal: AbortSignal,
  ) => Promise<{ file: PublishedFile; postId: string | null }>;
  showMessage?: (postId: string, button: HTMLButtonElement) => void;
}) {
  const window = useContext(AttachmentWindow);
  const localRow = useId();
  const row = list ? list.id + file.id : localRow;
  if (!window) return null;
  return (
    <>
      <AttachmentButton
        buttonId={row}
        compact
        item={file}
        index={index}
        language={language}
        open={(button) => {
          beforeOpen?.();
          window.open(row, file.id, button);
        }}
      />
      <ChannelFilePreview
        list={list}
        row={row}
        file={file}
        read={read}
        showMessage={showMessage}
        language={language}
      />
    </>
  );
}

export function ChannelFilePreview({
  row,
  list,
  file,
  previewContext,
  read,
  showMessage,
  language,
}: {
  row: string;
  list?: FilePreviewList;
  previewContext?: string;
  file: PublishedFile;
  read: (
    signal: AbortSignal,
  ) => Promise<{ file: PublishedFile; postId: string | null }>;
  showMessage?: (postId: string, button: HTMLButtonElement) => void;
  language: EntryLanguage;
}) {
  const window = useContext(AttachmentWindow);
  const removeRow = window?.removeRow;
  useLayoutEffect(() => () => removeRow?.(row), [removeRow, row]);
  const selected =
    window?.previous?.row === row ? window.previous : window?.selected;
  if (!window || selected?.row !== row || selected.fileId !== file.id)
    return null;
  const index = list?.files.findIndex((item) => item.id === file.id) ?? -1;
  const navigation =
    list &&
    index >= 0 &&
    (["previous", "next"] as const).map((direction) => {
      const neighbor = list.files[index + (direction === "previous" ? -1 : 1)];
      if (!neighbor || !filePreview(neighbor, window.connection)) return null;
      const label =
        direction === "previous"
          ? language === "ru"
            ? "Предыдущий файл"
            : "Previous file"
          : language === "ru"
            ? "Следующий файл"
            : "Next file";
      return (
        <button
          key={direction}
          className="media-action"
          type="button"
          aria-label={label}
          aria-keyshortcuts={
            direction === "previous" ? "ArrowLeft" : "ArrowRight"
          }
          data-tooltip={label}
          onClick={() => {
            const button = document.getElementById(list.id + neighbor.id);
            if (button instanceof HTMLButtonElement)
              window.stepTo(selected, button, neighbor.id);
          }}
        >
          <MediaMark icon={direction} />
        </button>
      );
    });
  return (
    <AttachmentPreview
      fileNavigation={navigation}
      waitForContent
      key={file.id}
      previewContext={previewContext}
      file={file}
      read={read}
      showMessage={showMessage}
      language={language}
      selection={selected}
      window={window}
      fallback={attachmentCopy[language].details}
    />
  );
}
