import {
  type CSSProperties,
  createContext,
  type ReactNode,
  type RefObject,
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
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  CardImagePostUnavailable,
  CardImageTemporarilyUnavailable,
} from "../mattermost/card-image-frame.ts";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { DraftFileIcon } from "./DraftAttachmentList.tsx";
import {
  ImageStage,
  MediaDownloads,
  MediaHeader,
  MediaSave,
} from "./MediaViewer.tsx";
import { capturePostBodyFocus } from "./PostBodyDisclosure.tsx";
import { PostImageDisclosure } from "./PostImageDisclosure.tsx";
import { PublishedPostLink } from "./PublishedPostLink.tsx";
import { publishedLinkTarget } from "./published-link-target.ts";
import type { InlineIllustration } from "./published-post-document.ts";
import { TimelineLayoutScrollOwner } from "./reading-disclosure.ts";
import { setTimelineScrollTop } from "./timeline-viewport.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./published-card-images.css";

type Connection = Pick<WorkspaceConnection, "openCardImageView">;
type NativeView = Awaited<ReturnType<Connection["openCardImageView"]>>;
type ReadRequest = Parameters<NativeView["readImage"]>[0];
type Frame = NonNullable<Awaited<ReturnType<NativeView["readImage"]>>>;
type Role = Extract<ReadRequest["role"], string> | InlineIllustration;
type Target = Pick<LocalPost, "channelId" | "id" | "updateAt">;
type Size = { width: number; height: number };

// A linked picture follows its enclosing anchor. Keep retry outside that anchor.
const LinkActions = createContext<HTMLSpanElement | null>(null);
export function IllustratedLink({ children }: { children: ReactNode }) {
  const [actions, setActions] = useState<HTMLSpanElement | null>(null);
  return (
    <LinkActions value={actions}>
      {children}
      <span ref={setActions} />
    </LinkActions>
  );
}

export const CardImageConnection = createContext<{
  connection: Connection;
  modal: (dialog: HTMLDialogElement | null) => void;
} | null>(null);

function orderedImagePlaces(cards: readonly IntegrationCard[]) {
  return JSON.stringify(
    cards.map((card) => [
      card.authorIcon?.url,
      card.thumbnail?.url,
      card.image?.url,
      card.footerIcon?.url,
    ]),
  );
}

// A post can be visible in the timeline and the thread pane at the same time.
const postAccessEvents = new WeakMap<Connection, EventTarget>();
function accessEvents(connection: Connection) {
  let events = postAccessEvents.get(connection);
  if (!events) {
    events = new EventTarget();
    postAccessEvents.set(connection, events);
  }
  return events;
}

function openObservation(
  connection: Connection,
  { channelId, id: postId, updateAt }: Target,
  owner: AbortSignal,
) {
  const target = { channelId, postId };
  let shared:
    | {
        view: Promise<NativeView>;
        lifetime: AbortController;
        readers: number;
      }
    | undefined;
  return async (
    place: Omit<ReadRequest, "updateAt">,
    signal: AbortSignal,
    retry: boolean,
  ) => {
    const active = AbortSignal.any([owner, signal]);
    active.throwIfAborted();
    let view: NativeView;
    if (!retry) {
      if (!shared) {
        const lifetime = new AbortController();
        const view = connection.openCardImageView(
          target,
          AbortSignal.any([owner, lifetime.signal]),
        );
        shared = { view, lifetime, readers: 0 };
      }
      const current = shared;
      current.readers++;
      signal.addEventListener(
        "abort",
        () => {
          if (--current.readers === 0) {
            current.lifetime.abort();
            shared = undefined;
          }
        },
        { once: true },
      );
      view = await current.view;
    } else {
      // A deliberate retry can confirm the post again without interrupting other roles.
      view = await connection.openCardImageView(target, active);
    }
    try {
      return await view.readImage({ ...place, updateAt }, active);
    } catch (error) {
      if (!active.aborted && error instanceof CardImagePostUnavailable)
        accessEvents(connection).dispatchEvent(new Event(postId));
      throw error;
    }
  };
}

type ReadFrame = ReturnType<typeof openObservation>;

export function useVisibleCardImages(
  root: RefObject<HTMLElement | null>,
  target: Target | undefined,
  cards: readonly IntegrationCard[] | "markdown",
) {
  const account = useContext(CardImageConnection);
  const enabled = Boolean(
    account?.connection.openCardImageView &&
      target &&
      (cards === "markdown" ||
        cards.some(
          (card) =>
            card.authorIcon || card.thumbnail || card.image || card.footerIcon,
        )),
  );
  const order = useMemo(
    () => (cards === "markdown" ? cards : orderedImagePlaces(cards)),
    [cards],
  );
  const { channelId, id, updateAt } = target ?? {};
  const postKey = JSON.stringify([channelId, id]);
  const connection = account?.connection;
  const [denied, setDenied] = useState<{
    connection: Connection;
    postKey: string;
    updateAt?: number;
  }>();
  const onDenied = useEffectEvent(() => {
    if (connection) setDenied({ connection, postKey, updateAt });
  });
  const [visible, setVisible] = useState<{
    near: boolean;
    postKey: string;
    connection: Connection;
    signal: AbortSignal;
  }>();
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !enabled || !connection || !id) return;
    const owner = new AbortController();
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!owner.signal.aborted && entry)
          setVisible({
            postKey,
            connection,
            signal: owner.signal,
            near: entry.isIntersecting,
          });
      },
      { root: element.closest(".timeline-scroll"), rootMargin: "240px 0px" },
    );
    accessEvents(connection).addEventListener(id, onDenied, {
      signal: owner.signal,
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      owner.abort();
    };
  }, [enabled, root, connection, postKey, id]);
  const scope =
    visible?.postKey === postKey &&
    visible.connection === connection &&
    !visible.signal.aborted
      ? visible.signal
      : undefined;
  // A reordered snapshot can replace a signed slot even at the same timestamp.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The signed reader belongs to the ordered image places.
  const read = useMemo(
    () =>
      scope && connection && channelId && id && updateAt
        ? openObservation(connection, { channelId, id, updateAt }, scope)
        : undefined,
    [scope, connection, channelId, id, updateAt, order],
  );
  const hidden =
    denied &&
    denied.connection === connection &&
    denied.postKey === postKey &&
    denied.updateAt === updateAt;
  return enabled && !hidden && id
    ? {
        postId: id,
        postKey,
        scope,
        read,
        near: visible?.near === true,
      }
    : null;
}

type CardImages = NonNullable<ReturnType<typeof useVisibleCardImages>>;

const copy = {
  en: {
    open: (label: string) => `Open image: ${label}`,
    loading: "Loading image",
    unavailable: "Image could not be loaded",
    retry: "Retry",
    checking: "Checking download",
    changed: "The image at this link has changed",
    downloadUnavailable: "Download temporarily unavailable",
    preview: "Preview",
    close: "Close image",
  },
  ru: {
    open: (label: string) => `Открыть изображение: ${label}`,
    loading: "Загружаем изображение",
    unavailable: "Изображение не загрузилось",
    retry: "Повторить",
    checking: "Проверяем скачивание",
    changed: "Картинка по этой ссылке изменилась",
    downloadUnavailable: "Скачивание временно недоступно",
    preview: "Предпросмотр",
    close: "Закрыть изображение",
  },
};

function imageBounds(role: Role) {
  const scale = window.devicePixelRatio || 1;
  if (typeof role === "string" && role !== "image") {
    const size = Math.ceil((role === "thumbnail" ? 56 : 16) * scale);
    return { maxWidth: size, maxHeight: size };
  }
  return {
    maxWidth: Math.max(1, Math.ceil((window.innerWidth - 32) * scale)),
    maxHeight: Math.max(1, Math.ceil((window.innerHeight - 88) * scale)),
  };
}

function CardImageViewer({
  frame,
  read,
  card,
  role,
  onUnavailable,
  origin,
  close,
  label,
  locale,
}: {
  frame: Extract<ImageState, { kind: "ready" }>;
  read: ReadFrame;
  card: number;
  role: Role;
  onUnavailable: (kind: "failure" | "absent") => void;
  origin: HTMLButtonElement;
  close: () => void;
  label: string;
  locale: EntryLanguage;
}) {
  const [attempt, setAttempt] = useState(0);
  const [checked, setChecked] = useState<{
    read: ReadFrame;
    attempt: number;
    save?: Frame["saveOriginal"];
    issue?: "downloadUnavailable" | "changed";
  }>();
  const unavailable = useEffectEvent(onUnavailable);
  useEffect(() => {
    if (read === frame.read) return;
    const request = new AbortController();
    void read({ card, role, ...imageBounds(role) }, request.signal, attempt > 0)
      .then((current) => {
        if (request.signal.aborted) return;
        if (!current) unavailable("absent");
        else if (current.originalDigest !== frame.originalDigest)
          setChecked({ read, attempt, issue: "changed" });
        else setChecked({ read, attempt, save: current.saveOriginal });
      })
      .catch((cause) => {
        if (request.signal.aborted) return;
        if (cause instanceof CardImageTemporarilyUnavailable)
          setChecked({ read, attempt, issue: "downloadUnavailable" });
        else unavailable("failure");
      });
    return () => request.abort();
  }, [read, frame, attempt, card, role]);
  const confirmed =
    read === frame.read
      ? { save: frame.save, issue: undefined }
      : checked?.read === read && checked.attempt === attempt
        ? checked
        : undefined;
  const issue = confirmed?.issue;
  const downloads = useContext(MediaDownloads);
  const imageHost = useRef<HTMLDivElement>(null);
  const imageFailed = useEffectEvent(() => onUnavailable("failure"));
  useLayoutEffect(() => {
    // Reuse the element decoded by the signed read. A new src assignment can
    // request the old revision again even when its grant is still alive.
    const image = frame.image;
    const host = imageHost.current;
    if (!host) return;
    image.draggable = false;
    image.addEventListener("error", imageFailed);
    host.append(image);
    return () => {
      image.removeEventListener("error", imageFailed);
      image.remove();
      image.style.removeProperty("transform");
    };
  }, [frame.image]);
  useLayoutEffect(() => {
    frame.image.alt = label;
  }, [frame.image, label]);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const summary = useId();
  const report = useContext(CardImageConnection)?.modal;
  useLayoutEffect(() => {
    const view = dialog.current;
    if (!view) return;
    const previous = document.activeElement;
    view.showModal();
    report?.(view);
    return () => {
      const owned =
        view.contains(document.activeElement) ||
        document.activeElement === document.body;
      const restoreFocus = capturePostBodyFocus(origin);
      view.close();
      report?.(null);
      if (owned)
        queueMicrotask(() => {
          if (
            origin.isConnected &&
            (document.activeElement === document.body ||
              document.activeElement === previous)
          )
            restoreFocus();
        });
    };
  }, [origin, report]);

  return createPortal(
    <WindowDialog
      presentation="screen"
      coversViewport
      ref={dialog}
      className="media-viewer media-gallery published-card-viewer"
      aria-labelledby={heading}
      aria-describedby={summary}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <MediaHeader
        heading={heading}
        name={label}
        language={locale}
        close={close}
        closeLabel={copy[locale].close}
        actions={
          downloads && (
            <>
              <small role="status">{issue ? copy[locale][issue] : ""}</small>
              {(confirmed?.save || ((!confirmed || issue) && frame.save)) && (
                <MediaSave
                  language={locale}
                  name={label}
                  save={confirmed?.save}
                  confirmation={
                    issue
                      ? {
                          label: copy[locale].retry,
                          retry: () => setAttempt((n) => n + 1),
                        }
                      : !confirmed
                        ? { label: copy[locale].checking }
                        : undefined
                  }
                />
              )}
            </>
          )
        }
      />
      <ImageStage language={locale} close={close}>
        <div ref={imageHost} style={{ display: "contents" }} />
      </ImageStage>
      <span hidden id={summary}>
        {frame.format} · {copy[locale].preview}
      </span>
    </WindowDialog>,
    document.body,
  );
}

type ImageState =
  | { kind: "loading"; reservedFailure?: true }
  | { kind: "failure" | "absent"; read: ReadFrame }
  | {
      kind: "ready";
      scope: CardImages["scope"];
      read: ReadFrame;
      confirmed?: ReadFrame;
      size: Size;
      url: string;
      originalDigest: string;
      image: HTMLImageElement;
      save?: (signal: AbortSignal) => Promise<void>;
      format: Frame["format"];
    };

export function PublishedCardImage({
  images,
  card,
  role,
  description,
  hint,
  site,
  label,
  locale,
}: {
  images: CardImages;
  card: number;
  role: Role;
  description?: ReactNode;
  hint?: Size;
  site?: string;
  label: string;
  locale: EntryLanguage;
}) {
  const text = copy[locale];
  const actions = useContext(LinkActions);
  const inline = typeof role === "object" ? role : undefined;
  const large = role === "image" || !!inline;
  const box = useRef<HTMLSpanElement>(null);
  const scroll = useRef<{
    pane: HTMLElement;
    before: number;
  } | null>(null);
  const owner = useContext(TimelineLayoutScrollOwner);
  const [state, setState] = useState<ImageState>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  const retried = useRef(0);
  const toggle = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (
      state.kind !== "loading" &&
      restoreFocus.current &&
      document.activeElement === document.body
    ) {
      const control =
        toggle.current ??
        box.current?.querySelector<HTMLButtonElement>(
          ".published-card-image-open, .published-card-image-retry, a[href]",
        );
      control?.focus({ preventScroll: true });
    }
    restoreFocus.current = false;
  }, [state]);
  const [opening, open] = useState<{
    button: HTMLButtonElement;
    scope: AbortSignal;
  }>();
  const painted = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => painted.current?.abort(), []);
  const { read, scope } = images;
  const ready = state.kind === "ready" && state.scope === scope && !!scope;
  const viewer = opening?.scope === scope ? opening?.button : undefined;
  const visible = images.near;
  // An open viewer performs its own revision check. Other Markdown
  // illustrations keep their frame until the new signed read settles.
  const settled =
    (ready && (!inline || !!viewer || state.confirmed === read)) ||
    (state.kind !== "loading" && state.read === read);

  useEffect(() => {
    if (!read || settled || !visible) return;
    const request = new AbortController();
    const deliberate = retry !== retried.current;
    retried.current = retry;
    const commit = (status: ImageState) => {
      const image = box.current;
      restoreFocus.current =
        !!image?.contains(document.activeElement) ||
        (!!toggle.current && toggle.current === document.activeElement);
      if (!owner && large && image) {
        const pane = image.closest<HTMLElement>(".timeline-scroll");
        if (pane) {
          const viewportTop = pane.getBoundingClientRect().top;
          const old = image.getBoundingClientRect();
          if (old.bottom <= viewportTop)
            scroll.current = { pane, before: old.height };
        }
      }
      painted.current?.abort();
      painted.current = status.kind === "ready" ? request : undefined;
      if (status.kind !== "ready") open(undefined);
      setState(status);
    };
    void read({ card, role, ...imageBounds(role) }, request.signal, deliberate)
      .then((frame) => {
        if (request.signal.aborted) return;
        if (!frame) {
          commit({ kind: "absent", read });
          return;
        }

        if (ready && state.originalDigest === frame.originalDigest) {
          // Keep the mounted grant. Releasing this confirmation also releases
          // its save action, so the viewer must still validate before saving.
          setState({ ...state, confirmed: read });
          return;
        }
        commit({
          kind: "ready",
          scope,
          read,
          size: { width: frame.sourceWidth, height: frame.sourceHeight },
          format: frame.format,
          url: frame.url,
          originalDigest: frame.originalDigest,
          image: frame.image,
          save: frame.saveOriginal,
        });
      })
      .catch(() => {
        if (request.signal.aborted) return;
        commit({ kind: "failure", read });
      });
    return () => {
      if (painted.current !== request) request.abort();
    };
  }, [
    read,
    scope,
    retry,
    role,
    card,
    large,
    settled,
    visible,
    owner,
    ready,
    state,
  ]);

  useLayoutEffect(() => {
    const anchor = scroll.current;
    scroll.current = null;
    if (!anchor?.pane.isConnected) return;
    const after = box.current?.getBoundingClientRect().height ?? 0;
    const delta = after - anchor.before;
    if (delta) setTimelineScrollTop(anchor.pane, anchor.pane.scrollTop + delta);
  });

  function invalidate(kind: "failure" | "absent") {
    if (!read) return;
    painted.current?.abort();
    setState((current) => (current === state ? { kind, read } : current));
    open(undefined);
  }
  function retryImage() {
    setState({ kind: "loading", reservedFailure: true });
    setRetry((value) => value + 1);
  }
  if (state.kind === "absent")
    return description ? <span ref={box}>{description}</span> : null;
  if (inline?.linked && state.kind === "failure")
    return (
      <>
        {description}
        {actions &&
          createPortal(
            <button
              type="button"
              className="published-card-image-retry"
              aria-label={text.retry + " · " + label}
              onAuxClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                if (actions.previousElementSibling instanceof HTMLAnchorElement)
                  actions.previousElementSibling.focus({ preventScroll: true });
                retryImage();
              }}
            >
              {text.retry}
            </button>,
            actions,
          )}
      </>
    );
  if (!large)
    return (
      <span
        className={`published-card-decoration published-card-${role}`}
        data-card-role={role}
        data-published-card-part={role === "thumbnail" ? role : undefined}
        data-ready={ready || undefined}
        aria-hidden="true"
      >
        {ready && (
          <img src={state.url} alt="" onError={() => invalidate("failure")} />
        )}
      </span>
    );
  const natural = state.kind === "ready" ? state.size : hint;
  const ratio = natural ? natural.width / natural.height : 4 / 3;
  const sized = inline && (inline.width || inline.height);
  const size = sized
    ? {
        width: inline.width || (inline.height ?? 0) * ratio,
        height: inline.height || (inline.width ?? 0) / ratio,
      }
    : natural;
  const failed = state.kind === "failure";
  const holdFailure = state.kind === "loading" && state.reservedFailure;
  const maxHeight = sized && size ? size.height : 320;
  const style = size
    ? ({
        "--image-height-limit": `${Math.min(size.height, maxHeight)}px`,
        "--image-height-percent": `${(100 * size.height) / size.width}%`,
        "--card-image-ratio": `${size.width} / ${size.height}`,
        "--card-image-natural": `${Math.min(size.width, (maxHeight * size.width) / size.height)}px`,
      } as CSSProperties)
    : undefined;
  const reserve = !!sized && !ready && !failed && !holdFailure;
  const separate = reserve && size && (size.width < 100 || size.height < 100);
  if (inline?.linked && !ready && !reserve)
    return (
      <>
        {description}
        <span role="status" aria-label={text.loading} />
      </>
    );
  const caption = (
    <span
      role="status"
      className={separate ? "markdown-image-caption" : undefined}
      aria-label={inline ? undefined : text.loading}
      aria-description={inline ? text.loading : undefined}
    >
      {inline ? label : <DraftFileIcon name="image" />}
    </span>
  );
  const raster = ready && (
    <img
      src={state.url}
      alt={inline ? label : ""}
      data-tooltip={inline?.linked ? inline.title : undefined}
      onError={() => invalidate("failure")}
    />
  );
  // Size the pixels independently of the minimum touch target.
  const illustration =
    raster && inline?.width && inline.height ? (
      <span className="markdown-image-sized">{raster}</span>
    ) : (
      raster
    );
  const frame = (
    <span
      ref={box}
      className="published-card-image"
      data-markdown-image={inline ? label : undefined}
      data-image-frame={inline && (ready || reserve) ? "" : undefined}
      data-card-role="image"
      data-published-card-part="image"
      data-state={ready ? "ready" : failed ? "failed" : "loading"}
      data-reserve-error={holdFailure || undefined}
      style={style}
    >
      {failed ? (
        <span role="alert">
          {inline && label}
          <span data-image-status="">
            {inline && " · "}
            {text.unavailable}
          </span>
        </span>
      ) : (
        !ready && !reserve && caption
      )}
      {inline?.linked ? (
        illustration
      ) : site && ready ? (
        <PublishedPostLink target={publishedLinkTarget(site)} label={label}>
          <img
            src={state.url}
            alt={label}
            onError={() => invalidate("failure")}
          />
        </PublishedPostLink>
      ) : (
        <button
          className={
            ready ? "published-card-image-open" : "published-card-image-retry"
          }
          type="button"
          data-tooltip={ready ? inline?.title : undefined}
          tabIndex={ready || failed ? undefined : -1}
          aria-disabled={!ready && !failed ? true : undefined}
          aria-label={
            ready ? text.open(label) : failed ? undefined : text.loading
          }
          onClick={(event) => {
            if (ready) open({ button: event.currentTarget, scope });
            else if (failed) retryImage();
          }}
        >
          {failed && text.retry}
          {illustration}
        </button>
      )}
      {ready && viewer && read && (
        <CardImageViewer
          frame={state}
          read={read}
          card={card}
          role={role}
          onUnavailable={invalidate}
          origin={viewer}
          close={() => open(undefined)}
          label={label}
          locale={locale}
        />
      )}
    </span>
  );
  // Share the grid cell so long labels can continue below the reserved
  // image without changing its aspect ratio or adding a disclosure column.
  const content =
    reserve && !separate ? (
      <span className="markdown-image-pending" style={style}>
        {frame}
        {caption}
      </span>
    ) : (
      frame
    );
  const graphic =
    !inline || inline.linked ? (
      content
    ) : (
      <PostImageDisclosure
        inline
        language={locale}
        label={label}
        postId={images.postId}
        toggleRef={toggle}
        eligible={(ready || reserve) && !!size && size.height >= 100}
        pending={reserve}
        place={`markdown:${inline.index}:${ready ? state.originalDigest : ""}`}
      >
        {content}
      </PostImageDisclosure>
    );
  return (
    <>
      {graphic}
      {separate && caption}
    </>
  );
}
