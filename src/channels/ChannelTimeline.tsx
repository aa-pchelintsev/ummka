import {
  Component,
  createRef,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  LocalChannelWindow,
  LocalPost,
} from "../mattermost/local-history.ts";
import type { OutgoingRow, TimelineMessage } from "./conversation-rows.ts";
import {
  HistoryPageAction,
  HistoryPageEdge,
  historyPageError,
} from "./HistoryPageEdge.tsx";
import {
  focusLiveUnread,
  LiveUnreadDivider,
  LiveUnreadStatus,
  TimelineEndJump,
  updateEndJump,
  useLiveUnread,
} from "./LiveUnread.tsx";
import { type LiveUnread, unreadViewportPosition } from "./live-unread.ts";
import { PageEdge } from "./PageEdge.tsx";
import { ReadingPaneLoading } from "./PanelState.tsx";
import {
  HistoricalPrivateMessage,
  usePrivateMessageWindow,
} from "./PrivateSystemMessages.tsx";
import { PostCentering, showPostArrival } from "./post-arrival.ts";
import {
  restoreDisclosurePosition,
  type TimelineLayoutScroll,
  TimelineLayoutScrollOwner,
} from "./reading-disclosure.ts";
import { captureTimelineDayFocus, TimelineDays } from "./TimelineDays.tsx";
import {
  type TimelineAuthor,
  TimelinePost,
  useTimelinePostFormat,
} from "./TimelinePost.tsx";
import {
  captureCardFragment,
  type ReadingFragment,
  visibleCardPart,
} from "./timeline-card-fragment.ts";
import { timelinePageReach } from "./timeline-paging.ts";
import {
  createTimelinePostTouch,
  startsTimelineDrag,
} from "./timeline-post-touch.ts";
import type {
  TimelineDirection,
  TimelineEdgeReads,
} from "./timeline-reader.ts";
import {
  appendedMessagePosition,
  isReadingVisible,
  isTimelineRangeClamp,
  isTimelineScrollPosition,
  measureTimeline,
  observeTimelineContent,
  observeTimelineOffset,
  pendingTimelineMovement,
  positionTimelineTarget,
  recordTimelineScroll,
  restoreTimelineAnchor,
  setTimelineScrollTop,
  type TimelinePlace,
  type TimelineScrollCorrection,
  type TimelineViewport,
  trackTimelineReader,
} from "./timeline-viewport.ts";
import { OwnPublishedPost, retainPostRows } from "./use-own-published-post.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import "./timeline.css";

const copy = {
  en: {
    history: "Channel messages",
    offline: "Offline",
    savedOffline: "Offline · Saved on this device",
    unknownDate: "Unknown date",
    cold: "No history saved on this device yet.",
    empty: "There are no messages in this channel yet.",
    partial: "No messages in this part of the history.",
    limited: "Earlier messages are unavailable on this server.",
    loading: "Loading messages…",
    failed: {
      older: "Couldn’t load earlier messages",
      newer: "Couldn’t load later messages",
    },
    gap: "History between these messages hasn’t loaded yet.",
    older: "Earlier messages have not been loaded.",
    newer: "Later messages have not been loaded.",
    readOlder: "Show earlier messages",
    readNewer: "Show later messages",
    latestFailed: "Couldn’t load the latest messages.",
  },
  ru: {
    history: "Сообщения канала",
    offline: "Без сети",
    savedOffline: "Без сети · Сохранено на устройстве",
    unknownDate: "Дата неизвестна",
    cold: "На устройстве ещё нет истории этого канала.",
    empty: "В этом канале пока нет сообщений.",
    partial: "В этом участке истории нет сообщений.",
    limited: "Более ранние сообщения недоступны на сервере.",
    loading: "Загружаем ленту…",
    failed: {
      gap: "Лента между этими сообщениями ещё не загружена.",
      older: "Лента выше не загрузилась",
      newer: "Лента ниже не загрузилась",
    },
    gap: "Лента между этими сообщениями ещё не загружена.",
    older: "Лента выше ещё не загружена.",
    newer: "Лента ниже ещё не загружена.",
    readOlder: "Показать более ранние сообщения",
    readNewer: "Показать более новые сообщения",
    latestFailed: "Последние сообщения не загрузились.",
  },
} as const;
const noEdgeReads: TimelineEdgeReads = {};
const edgeLoading = (edges: TimelineEdgeReads) =>
  Object.values(edges).some((edge) => edge?.status === "loading");
export type TimelineProps = {
  initialUnreadId?: string | null;
  manualUnreadId?: string | null;
  visible?: boolean;
  viewport?: TimelineViewport;
  channelId: string;
  page: LocalChannelWindow | null;
  locale: keyof typeof copy;
  timeZone?: string;
  offline: boolean;
  inaccessibleBefore?: number;
  author: TimelineAuthor;
  onOpenThread?: (post: LocalPost) => void;
  openThreadPostId?: string;
  collapsedThreads?: boolean;
  address?: { requestId: number; anchorId: string; threadContext?: boolean };
  restoredPosition?: { requestId: number; place: TimelinePlace };
  edgeReads?: TimelineEdgeReads;
  onPrepareEdge?: (
    direction: TimelineDirection,
    postId: string,
  ) => Promise<(() => void) | undefined> | undefined;
  onReadEdge?: (
    direction: TimelineDirection,
    postId: string,
    intent?: "scroll",
  ) => void;
  messages?: readonly TimelineMessage[];
  renderOutgoing?: (post: OutgoingRow) => ReactNode;
  ownName?: string;
  localNotice?: ReactNode;
  waitingMessage?: string;
  unread?: LiveUnread;
  onOpenUnread?: (candidates: readonly string[]) => Promise<boolean>;
  onLoadLatest?: (signal: AbortSignal) => Promise<string | null>;
  onLatestError?: (message: string) => void;
  savedNewer?: boolean;
  savedNewerEdge?: boolean;
};

type ScrollProps = {
  channelId: string;
  timeZone?: string;
  label: string;
  children: ReactNode;
  viewport?: TimelineViewport;
  historical: boolean;
  page: LocalChannelWindow | null;
  edgeReads: TimelineEdgeReads;
  onPrepareEdge?: TimelineProps["onPrepareEdge"];
  onAutoPage?: TimelineProps["onReadEdge"];
  canReadNewer: boolean;
  messages: readonly TimelineMessage[];
  restoredPosition?: TimelineProps["restoredPosition"];
  unread?: LiveUnread;
  jump?: ReactNode;
  onScrollIntent?: () => void;
};
type ReadingSnapshot = {
  place: TimelinePlace | null;
  fragment?: ReadingFragment;
};
type ScrollSnapshot = ReadingSnapshot & {
  focused?: HTMLElement;
  postFocus?: ReturnType<typeof captureTimelineDayFocus>;
  edge?: { direction: TimelineDirection; gapId?: string };
};

// A stationary channel edge receives no native scroll event. Honor scroll
// chaining from the input target before interpreting the gesture there.
function chainsToChannel(
  pane: HTMLElement,
  target: Node,
  direction: TimelineDirection,
) {
  let item = target instanceof Element ? target : target.parentElement;
  while (item && item !== pane) {
    if (item instanceof HTMLElement && item.clientHeight > 0) {
      const style = getComputedStyle(item);
      if (["auto", "scroll", "overlay"].includes(style.overflowY)) {
        const remaining =
          direction === "older"
            ? item.scrollTop
            : item.scrollHeight - item.clientHeight - item.scrollTop;
        if (
          remaining > 0 ||
          ["contain", "none"].includes(style.overscrollBehaviorY)
        )
          return false;
      }
    }
    item = item.parentElement;
  }
  return true;
}

class TimelineScroller extends Component<ScrollProps> {
  private readonly pane = createRef<HTMLElement>();
  getScrollPane() {
    return this.pane.current;
  }
  private lastScrollEdge?: { direction: TimelineDirection; postId: string };
  private touchPoint?: { x: number; y: number; scrolling: boolean };

  private focusFrame?: number;

  private finishFocusScroll = () => {
    if (this.focusFrame === undefined) return;
    cancelAnimationFrame(this.focusFrame);
    this.focusFrame = undefined;
    if (this.pane.current) observeTimelineOffset(this.pane.current);
  };

  private readAtRest(target: EventTarget | null, delta: number) {
    const pane = this.pane.current;
    if (!pane || !(target instanceof Node) || !pane.contains(target)) return;
    const direction = delta < 0 ? "older" : "newer";
    if (!chainsToChannel(pane, target, direction)) return;
    this.centering.cancel();
    this.props.onScrollIntent?.();
    this.finishFocusScroll();
    this.requestNearEdge(pane, direction, target);
  }

  private requestNearEdge(
    pane: HTMLElement,
    direction: TimelineDirection,
    inputTarget?: Node,
  ) {
    const reach = timelinePageReach(pane, direction);
    const near = inputTarget ? reach?.atEdge : reach?.remote;
    if (edgeLoading(this.props.edgeReads)) return;
    const duplicate = (side: TimelineDirection, id: string) =>
      !inputTarget &&
      this.lastScrollEdge?.direction === side &&
      this.lastScrollEdge.postId === id;
    const edge = this.props.page?.[direction];
    let postId: string | undefined;
    if (
      near &&
      (direction === "older" || this.props.canReadNewer) &&
      edge?.kind === "more" &&
      !this.props.edgeReads[direction] &&
      !duplicate(direction, edge.postId)
    )
      postId = edge.postId;
    // A visible gap takes the single paging slot before an offscreen edge.
    if ((!postId || !reach?.atEdge) && this.props.page?.gapsBefore?.length) {
      const frame = pane.getBoundingClientRect();
      for (const marker of pane.querySelectorAll<HTMLElement>(
        "[data-history-gap]",
      )) {
        const id = marker.dataset.historyGap;
        if (!id || this.props.edgeReads[id] || duplicate("older", id)) continue;
        const rect = marker.getBoundingClientRect();
        if (rect.height && rect.bottom > frame.top && rect.top < frame.bottom) {
          direction = "older";
          postId = id;
          break;
        }
      }
    }
    if (!postId) {
      if (!inputTarget && !near && !this.props.page?.gapsBefore?.length)
        this.lastScrollEdge = undefined;
      if (
        !inputTarget &&
        !near &&
        edge?.kind === "more" &&
        !this.props.edgeReads[direction] &&
        (direction === "older" || this.props.canReadNewer)
      ) {
        const ready = this.props.onPrepareEdge?.(direction, edge.postId);
        if (ready && reach) {
          const stillHere = trackTimelineReader(pane);
          const page = this.props.page;
          void ready.then((apply) => {
            if (
              apply &&
              this.pane.current === pane &&
              page === this.props.page &&
              stillHere() &&
              !edgeLoading(this.props.edgeReads) &&
              timelinePageReach(pane, direction)
            )
              apply();
          });
        }
      }
      return;
    }
    this.lastScrollEdge = { direction, postId };
    const focusedEdge = document.activeElement?.closest<HTMLElement>(
      this.props.page?.gapsBefore?.includes(postId)
        ? `[data-history-gap="${CSS.escape(postId)}"]`
        : `[data-channel-edge="${direction}"]`,
    );
    if (focusedEdge && pane.contains(focusedEdge))
      focusedEdge.focus({ preventScroll: true });
    this.props.onAutoPage?.(direction, postId, "scroll");
  }
  private readonly postTouch = createTimelinePostTouch(true);
  private readonly frame = createRef<HTMLDivElement>();
  private resize?: ResizeObserver;
  private observedContent = new Set<Element>();
  private readonly centering = new PostCentering();
  private clearArrival?: () => void;
  cancelArrival() {
    this.centering.cancel();
    this.clearArrival?.();
    this.clearArrival = undefined;
  }
  positionPost(id: string, threadContext = false) {
    this.cancelArrival();
    const pane = this.pane.current,
      row = pane?.querySelector<HTMLElement>(
        `[data-post-id="${CSS.escape(id)}"]`,
      );
    if (!pane || !row) return false;
    if (!threadContext)
      (row.closest<HTMLElement>("article[data-post-id]") ?? row).focus({
        preventScroll: true,
      });
    this.centering.schedule(pane, row, () => {
      // A linked reply keeps focus in the thread. No focus reveal can
      // account for a new channel offset before the scroll event arrives.
      if (threadContext) {
        const movement = pendingTimelineMovement(pane);
        // The frame can precede onScroll. Use the same exact range check
        // when a folded card has clamped the offset to a fractional pixel.
        if (
          movement &&
          !this.centering.isZoomRounding(pane, movement) &&
          !isTimelineRangeClamp(pane, this.readingPlace)
        )
          return;
        observeTimelineOffset(pane);
      }
      const frame = this.frame.current;
      if (frame) this.fitPane(pane, frame.getBoundingClientRect());
      this.lastCorrection = undefined;
      this.followedEndAt = undefined;
      positionTimelineTarget(pane, row, "center");
      this.rememberReading(pane);
    });
    if (!threadContext) this.clearArrival = showPostArrival(row);
    return true;
  }
  scrollToUnread(id: string) {
    const pane = this.pane.current;
    const row = pane?.querySelector<HTMLElement>(
      `article[data-post-id="${CSS.escape(id)}"]`,
    );
    const divider = row?.previousElementSibling;
    if (!pane?.clientHeight || !divider?.matches("[data-live-unread]"))
      return false;
    positionTimelineTarget(
      pane,
      divider,
      Math.min(95, pane.clientHeight * 0.17),
    );
    this.followedEndAt = undefined;
    this.rememberReading(pane);
    return true;
  }
  focusUnread(id: string, loaded = false) {
    const pane = this.pane.current;
    if (!pane || !focusLiveUnread(pane, id, loaded)) return false;
    this.cancelArrival();
    this.lastCorrection = undefined;
    this.followedEndAt = undefined;
    return true;
  }
  jumpToEnd(moveFocus: boolean, postId = this.props.page?.posts[0]?.id) {
    const pane = this.pane.current;
    if (!pane) return;
    this.cancelArrival();
    this.lastCorrection = undefined;
    setTimelineScrollTop(pane, pane.scrollHeight);
    this.followedEndAt = this.props.historical ? undefined : pane.scrollTop;
    if (moveFocus) {
      const row =
        postId &&
        pane
          .querySelector<HTMLElement>(`[data-post-id="${CSS.escape(postId)}"]`)
          ?.closest<HTMLElement>("article[data-post-id]");
      (row || pane).focus({ preventScroll: true });
    }
    this.rememberReading(pane);
    this.observeUnread();
  }
  private restoredRequest?: number;
  private hiddenPlace: ReadingSnapshot | undefined = { place: null };
  private lastCorrection?: TimelineScrollCorrection;
  private followedEndAt?: number;
  private fittedViewport?: { width: number; height: number };
  private readingPlace?: ReadingSnapshot &
    ReturnType<typeof recordTimelineScroll>;

  componentDidMount() {
    const pane = this.pane.current;
    if (this.props.viewport) this.props.viewport.current = pane;
    const frame = this.frame.current;
    if (!pane || !frame) return;
    const size = frame.getBoundingClientRect();
    this.fitPane(pane, size);
    if (this.restoredRequest === undefined)
      setTimelineScrollTop(pane, pane.scrollHeight);
    else observeTimelineOffset(pane);
    this.rememberReading(pane);
    this.observeUnread();
    this.resize = new ResizeObserver((entries) => {
      if (!this.pane.current) return;
      const view = entries.find((entry) => entry.target === frame);
      if (view) this.fitPane(pane, view.contentRect);
      else if (
        entries.some((entry) => entry.target === document.documentElement)
      )
        this.fitPane(pane, frame.getBoundingClientRect());
      if (entries.some((entry) => this.observedContent.has(entry.target)))
        this.restoreContentLayout(pane);
      this.rememberReading(pane);
      this.observeUnread();
    });
    this.resize.observe(frame);
    this.resize.observe(document.documentElement);
    this.watchContent(pane);
  }

  private watchContent(pane: HTMLElement) {
    const resize = this.resize;
    if (!resize) return;
    // Two cards can change height while the entire row retains its size.
    this.observedContent = observeTimelineContent(
      resize,
      this.observedContent,
      pane,
      ":scope > .timeline-day-group > article, :scope > .timeline-day-group > article [data-published-card]",
    );
  }

  private viewportChanged() {
    return (
      this.fittedViewport?.width !== window.innerWidth ||
      this.fittedViewport.height !== window.innerHeight
    );
  }

  private restoreContentLayout(pane: HTMLElement) {
    const reading = this.readingPlace;
    const end = Math.max(0, pane.scrollHeight - pane.clientHeight);
    if (
      !reading ||
      !pane.clientHeight ||
      !isTimelineScrollPosition(pane, reading)
    )
      return;
    // Measure after restoring the last rendered position. A card or message
    // can change height in a commit after the viewport already reached its size.
    if (
      reading.place?.anchors.length ||
      (!reading.place &&
        end - pane.scrollTop > 2 &&
        this.props.page?.newer.kind === "end" &&
        !this.props.historical &&
        !edgeLoading(this.props.edgeReads))
    )
      this.restore(pane, reading.place, reading.fragment);
  }

  private readonly layoutScroll: TimelineLayoutScroll = {
    disclosure: (place) => {
      const pane = this.pane.current;
      if (place.pane !== pane) return;
      restoreDisclosurePosition(place);
      this.lastCorrection = undefined;
      this.followedEndAt = undefined;
      // The requested message becomes the reading position even when scrollTop stays put.
      this.readingPlace = this.measureReading(pane);
    },
  };

  private readingFragment(pane: HTMLElement, place: TimelinePlace | null) {
    const first = place?.anchors[0];
    if (!first?.published || first.offset > 0) return;
    const row = pane.querySelector<HTMLElement>(
      `[data-post-id="${CSS.escape(first.id)}"]`,
    );
    if (!row) return;
    return captureCardFragment(pane, row);
  }

  private measureReading(
    pane: HTMLElement,
    historical = this.props.historical || edgeLoading(this.props.edgeReads),
  ) {
    const place = this.place(pane, historical);
    return {
      ...recordTimelineScroll(pane),
      place,
      fragment: this.readingFragment(pane, place),
    };
  }

  private rememberReading(pane: HTMLElement) {
    if (!pane.clientHeight || this.viewportChanged()) return;
    if (
      this.lastCorrection?.clamped &&
      this.lastCorrection.top === pane.scrollTop &&
      this.readingPlace?.place
    ) {
      Object.assign(
        this.readingPlace,
        recordTimelineScroll(pane, this.readingPlace.withinFollowDistance),
      );
      return;
    }
    this.readingPlace = this.measureReading(pane);
  }

  private beforeLayout(pane: HTMLElement, historical: boolean) {
    const saved = this.readingPlace;
    // A row can grow before React appends a post and before ResizeObserver
    // sees the growth. Keep the last live end unless the reader moved.
    if (
      saved?.place === null &&
      !historical &&
      isReadingVisible(pane) &&
      isTimelineScrollPosition(pane, saved)
    )
      return saved;
    // Responsive rows can already have reflowed at the old pane width.
    if (saved && (this.viewportChanged() || this.lastCorrection?.clamped)) {
      const limit = Math.max(0, pane.scrollHeight - pane.clientHeight);
      if (
        (!historical || saved.place) &&
        (pane.scrollTop === saved.top ||
          pane.scrollTop === Math.min(saved.top, limit))
      )
        return saved;
    }
    return this.measureReading(pane, historical);
  }

  private handleReaderMovement(pane: HTMLElement, movement: number) {
    if (!movement || this.focusFrame !== undefined) return;
    if (this.centering.pending && this.centering.isZoomRounding(pane, movement))
      return;
    this.centering.cancel();
    this.props.onScrollIntent?.();
    this.requestNearEdge(pane, movement < 0 ? "older" : "newer");
  }

  private fitPane(pane: HTMLElement, { width, height }: DOMRectReadOnly) {
    if (!width || !height) return;
    const inline = `${width}px`;
    const block = `${height}px`;
    if (
      pane.style.width === inline &&
      pane.style.height === block &&
      !this.viewportChanged()
    )
      return;
    // Sample before an anchor write can mask the drag, then check for
    // nearby pages at the fitted height. The later scroll event sees no delta.
    const movement = observeTimelineOffset(pane);
    const dragged = movement && !isTimelineRangeClamp(pane, this.readingPlace);
    const reading = this.beforeLayout(
      pane,
      this.props.historical || edgeLoading(this.props.edgeReads),
    );
    pane.style.width = inline;
    pane.style.height = block;
    this.fittedViewport = {
      width: window.innerWidth,
      height: window.innerHeight,
    };
    this.restore(pane, reading.place, reading.fragment);
    if (dragged) this.handleReaderMovement(pane, movement);
  }

  componentWillUnmount() {
    this.finishFocusScroll();
    this.cancelArrival();
    this.resize?.disconnect();
    if (this.props.viewport) this.props.viewport.current = null;
  }

  // Measure the previous DOM immediately before React replaces it.
  getSnapshotBeforeUpdate(previous: ScrollProps): ScrollSnapshot | "hidden" {
    const pane = this.pane.current;
    if (!pane || previous.channelId !== this.props.channelId)
      return { place: null };
    if (!pane.clientHeight) return "hidden";
    const active = document.activeElement;
    const focused =
      active instanceof HTMLElement && pane.contains(active)
        ? active
        : undefined;
    const gapId = focused?.dataset.historyGap;
    const direction = gapId ? "older" : focused?.dataset.channelEdge;
    const historical =
      previous.historical ||
      this.props.historical ||
      edgeLoading(previous.edgeReads) ||
      edgeLoading(this.props.edgeReads);
    const append =
      !historical &&
      previous.page?.newer.kind === "end" &&
      this.props.page?.newer.kind === "end"
        ? appendedMessagePosition(pane, previous.messages, this.props.messages)
        : undefined;
    let reading: ReadingSnapshot;
    if (append === "end") reading = { place: null };
    else if (append === "anchor") {
      const saved = this.readingPlace;
      reading =
        saved?.place && isTimelineScrollPosition(pane, saved)
          ? saved
          : this.measureReading(pane, true);
    } else reading = this.beforeLayout(pane, historical);
    return {
      ...reading,
      // Post actions manage their own focus during local edits and reactions.
      focused:
        previous.page !== this.props.page ||
        edgeLoading(previous.edgeReads) !== edgeLoading(this.props.edgeReads)
          ? focused
          : undefined,
      postFocus: captureTimelineDayFocus(
        focused,
        previous.timeZone !== this.props.timeZone,
      ),
      edge:
        direction === "older" || direction === "newer"
          ? { direction, gapId }
          : undefined,
    };
  }

  private place(pane: HTMLElement, historical: boolean) {
    const place = measureTimeline(pane, !historical);
    // Content can grow before React's next update while the scrollTop stays
    // where the reader last followed the end.
    if (
      !historical &&
      (place.atBottom ||
        (isReadingVisible(pane) &&
          this.followedEndAt !== undefined &&
          Math.abs(place.top - this.followedEndAt) <= 2))
    )
      return null;
    this.followedEndAt = undefined;
    return place;
  }

  componentDidUpdate(
    previous: ScrollProps,
    _state: unknown,
    snapshot: ScrollSnapshot | "hidden",
  ) {
    const pane = this.pane.current;
    if (previous.channelId !== this.props.channelId) {
      this.readingPlace = undefined;
    }
    if (previous.viewport !== this.props.viewport) {
      if (previous.viewport) previous.viewport.current = null;
      if (this.props.viewport) this.props.viewport.current = pane;
    }
    if (!pane) return;
    this.watchContent(pane);
    if (!pane.clientHeight) {
      // The compact frame hides the channel while its thread or navigation is visible.
      if (snapshot !== "hidden") this.hiddenPlace = snapshot;
      return;
    }
    const reading = snapshot === "hidden" ? this.hiddenPlace : snapshot;
    this.hiddenPlace = undefined;
    if (reading) {
      this.restore(pane, reading.place, reading.fragment);
      if (this.viewportChanged())
        this.readingPlace = { ...reading, ...recordTimelineScroll(pane) };
    }
    if (previous.page !== this.props.page || edgeLoading(previous.edgeReads))
      this.lastScrollEdge = undefined;
    if (snapshot !== "hidden" && document.activeElement === document.body)
      snapshot.postFocus?.(pane);
    if (snapshot !== "hidden" && snapshot.edge)
      this.restoreEdgeFocus(pane, snapshot.edge, previous, snapshot.place);
    else if (
      snapshot !== "hidden" &&
      snapshot.focused &&
      (!snapshot.focused.isConnected ||
        snapshot.focused.matches(":disabled")) &&
      (document.activeElement === document.body ||
        document.activeElement === snapshot.focused)
    )
      pane.focus({ preventScroll: true });
    this.rememberReading(pane);
    this.observeUnread();
  }

  private observeUnread = () => {
    const pane = this.pane.current;
    const jump = this.frame.current?.querySelector<HTMLButtonElement>(
      ".timeline-unread-jump",
    );
    if (pane) updateEndJump(pane, jump);
    const { page, unread } = this.props;
    if (!page || !unread) return;
    const position = unreadViewportPosition(pane, "channel");
    if (position !== "inactive")
      unread.observeView(
        page.posts,
        page.newer.kind === "end",
        position === "following",
      );
  };

  private restoreEdgeFocus(
    pane: HTMLElement,
    { direction, gapId }: NonNullable<ScrollSnapshot["edge"]>,
    previous: ScrollProps,
    place: TimelinePlace | null,
  ) {
    const { page, edgeReads } = this.props;
    const key = gapId ?? direction;
    const read = edgeReads[key];
    if (read?.status === "loading") return;
    if (read?.status === "error") {
      pane
        .querySelector<HTMLButtonElement>(
          gapId
            ? `[data-history-gap="${CSS.escape(gapId)}"] button`
            : `[data-channel-edge="${direction}"] button`,
        )
        ?.focus({ preventScroll: true });
      return;
    }
    if (!page || (page === previous.page && !previous.edgeReads[key])) return;
    const older = direction === "older";
    const boundaryId =
      gapId ??
      (older ? previous.page?.posts.at(-1) : previous.page?.posts[0])?.id;
    const index = page.posts.findIndex((post) => post.id === boundaryId);
    const atEdge =
      !place?.anchors.length ||
      place.anchors.some((row) => row.id === boundaryId);
    const nearest =
      index >= 0 && atEdge ? page.posts[index + (older ? 1 : -1)] : undefined;
    // A cached reprojection can finish a read without advancing its edge.
    // Resume tab navigation at the currently visible post when that happens.
    let target = nearest?.id;
    if (!target) {
      const { anchors } = measureTimeline(pane);
      target =
        (anchors.find((row) => row.offset >= 0) ?? anchors[0])?.id ??
        boundaryId;
    }
    const row = target
      ? pane.querySelector<HTMLElement>(
          `[data-post-id="${CSS.escape(target)}"]`,
        )
      : null;
    (row?.closest<HTMLElement>("article[data-post-id]") ?? pane).focus({
      preventScroll: true,
    });
  }

  private restore(
    pane: HTMLElement,
    place: TimelinePlace | null,
    fragment?: ReadingFragment,
  ) {
    const restored = this.props.restoredPosition;
    const returning = restored && restored.requestId !== this.restoredRequest;
    if (returning) {
      this.restoredRequest = restored.requestId;
      place = restored.place;
      fragment = undefined;
    }
    const correction = this.lastCorrection;
    this.lastCorrection = undefined;
    if (!place || (place.atBottom && !place.anchors.length)) {
      setTimelineScrollTop(pane, pane.scrollHeight);
      if (returning || this.followedEndAt !== undefined)
        this.followedEndAt = pane.scrollTop;
      return;
    }
    this.followedEndAt = undefined;
    let reading: ReadingFragment["parts"][number] | undefined;
    let originalRow: ReadingFragment["parts"][number] | undefined;
    for (const anchor of place.anchors) {
      const row = pane.querySelector<HTMLElement>(
        `[data-post-id="${CSS.escape(anchor.id)}"],[data-local-id="${CSS.escape(anchor.id)}"]`,
      );
      if (!row) continue;
      if (fragment?.row !== row) {
        reading = { node: row, offset: anchor.offset };
        break;
      }
      reading = visibleCardPart(pane, fragment);
      if (reading) break;
      // When the visible fragment is gone, preserve the next visible post.
      originalRow = { node: row, offset: anchor.offset };
    }
    reading ??= originalRow;
    if (reading) {
      this.lastCorrection = restoreTimelineAnchor(
        pane,
        reading.node,
        { top: place.top, offset: reading.offset },
        correction,
      );
    } else setTimelineScrollTop(pane, place.top);
  }

  render() {
    return (
      <div className="timeline-frame" ref={this.frame}>
        <section
          className="timeline-scroll"
          data-channel-id={this.props.channelId}
          {...this.postTouch}
          data-reading-end={this.props.page?.newer.kind === "end" || undefined}
          data-latest={
            (!this.props.historical && this.props.messages.length > 0) ||
            undefined
          }
          // biome-ignore lint/a11y/noNoninteractiveTabindex: This scrollable region is a keyboard target for Page and arrow keys.
          tabIndex={0}
          ref={this.pane}
          onPointerDown={(event) => {
            if (!startsTimelineDrag(event, this.centering.pending)) return;
            this.centering.cancel();
            this.finishFocusScroll();
          }}
          onFocusCapture={({ target, currentTarget }) => {
            // A modal can take focus before the held finger leaves its original post.
            this.finishFocusScroll();
            if (!currentTarget.contains(target)) {
              this.touchPoint = undefined;
              return;
            }
            observeTimelineOffset(currentTarget);
            if (target !== currentTarget) {
              // WebKit can reveal a newly focused control after focusin.
              this.focusFrame = requestAnimationFrame(this.finishFocusScroll);
            }
          }}
          onWheel={(event) => {
            if (
              !event.defaultPrevented &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              !event.shiftKey &&
              Math.abs(event.deltaY) > Math.abs(event.deltaX)
            )
              this.readAtRest(event.target, event.deltaY);
          }}
          onTouchStartCapture={({ touches }) => {
            const finger = touches[0];
            this.touchPoint =
              touches.length === 1
                ? {
                    x: finger.clientX,
                    y: finger.clientY,
                    scrolling: false,
                  }
                : undefined;
          }}
          onTouchMoveCapture={({ touches, target }) => {
            const previous = this.touchPoint;
            if (touches.length !== 1) {
              this.touchPoint = undefined;
              return;
            }
            if (!previous) return;
            const finger = touches[0];
            const delta = previous.y - finger.clientY;
            const horizontal = Math.abs(previous.x - finger.clientX);
            if (!previous.scrolling) {
              if (Math.max(Math.abs(delta), horizontal) <= 8) return;
              // A horizontal gesture keeps its axis even at a code block's
              // limit, where the browser cannot emit a nested scroll event.
              if (horizontal >= Math.abs(delta)) {
                this.touchPoint = undefined;
                return;
              }
            }
            this.touchPoint = {
              x: finger.clientX,
              y: finger.clientY,
              scrolling: true,
            };
            if (Math.abs(delta) > horizontal) this.readAtRest(target, delta);
          }}
          onKeyDown={(event) => {
            if (
              event.defaultPrevented ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey
            )
              return;
            const target = event.target as HTMLElement;
            if (
              target.isContentEditable ||
              target.closest(
                "input, textarea, select, [contenteditable=true], audio[controls], video[controls]",
              ) ||
              (event.key === " " &&
                target.closest("button, [role=button], summary"))
            )
              return;
            if (
              ["ArrowUp", "PageUp", "Home"].includes(event.key) ||
              (event.key === " " && event.shiftKey)
            )
              this.readAtRest(target, -1);
            else if (["ArrowDown", "PageDown", "End", " "].includes(event.key))
              this.readAtRest(target, 1);
          }}
          onScroll={() => {
            const pane = this.pane.current;
            if (!pane) return;
            const top = pane.scrollTop;
            const movement = observeTimelineOffset(pane);
            const previous = this.readingPlace?.top;
            if (
              this.readingPlace &&
              isTimelineRangeClamp(pane, this.readingPlace)
            ) {
              Object.assign(
                this.readingPlace,
                recordTimelineScroll(
                  pane,
                  this.readingPlace.withinFollowDistance,
                ),
              );
              return;
            }
            this.handleReaderMovement(pane, movement);
            if (previous !== top) this.rememberReading(pane);
            this.observeUnread();
          }}
          aria-label={this.props.label}
        >
          <TimelineLayoutScrollOwner value={this.layoutScroll}>
            <span aria-hidden="true" className="timeline-range-marker" />
            {this.props.children}
            <span aria-hidden="true" className="timeline-range-marker" />
          </TimelineLayoutScrollOwner>
        </section>
        {this.props.jump}
      </div>
    );
  }
}

export function ChannelTimeline({
  initialUnreadId,
  manualUnreadId,
  visible = true,
  viewport,
  channelId,
  page,
  locale,
  timeZone,
  offline,
  inaccessibleBefore,
  author,
  onOpenThread,
  openThreadPostId,
  collapsedThreads,
  address,
  restoredPosition,
  edgeReads = noEdgeReads,
  onPrepareEdge,
  onReadEdge,
  messages,
  renderOutgoing,
  ownName,
  localNotice,
  waitingMessage,
  unread,
  onOpenUnread,
  onLoadLatest,
  onLatestError,
  savedNewer,
  savedNewerEdge,
}: TimelineProps) {
  const scroller = useRef<TimelineScroller>(null);
  const jumpButton = useRef<HTMLButtonElement>(null);
  const [jumping, setJumping] = useState(false);
  const [latestLanding, setLatestLanding] = useState<string>();
  const latestJump = useRef<{
    controller: AbortController;
    load: NonNullable<TimelineProps["onLoadLatest"]>;
  }>(undefined);
  const cancelLatestJump = useCallback(() => {
    if (!latestJump.current) return;
    latestJump.current.controller.abort();
    latestJump.current = undefined;
    setJumping(false);
    setLatestLanding(undefined);
  }, []);
  useLayoutEffect(() => {
    if (
      latestJump.current &&
      (!visible || latestJump.current.load !== onLoadLatest)
    )
      cancelLatestJump();
  }, [visible, onLoadLatest, cancelLatestJump]);
  useLayoutEffect(() => () => latestJump.current?.controller.abort(), []);
  const personal = usePrivateMessageWindow(
    { channelId },
    page?.newer.kind === "end" ? scroller : undefined,
  );
  const positioned = useRef<number | null>(null);
  const [unreadLanding, setUnreadLanding] = useState<{
    unread: LiveUnread;
    fresh: ReturnType<LiveUnread["getSnapshot"]>["fresh"];
  }>();
  useEffect(() => {
    if (!address) {
      positioned.current = null;
      scroller.current?.cancelArrival();
      return;
    }
    if (
      positioned.current !== address.requestId &&
      page &&
      (!address.threadContext || visible) &&
      scroller.current?.positionPost(address.anchorId, address.threadContext)
    )
      positioned.current = address.requestId;
  }, [address, page, visible]);
  const text = copy[locale];
  const time = useTimelinePostFormat(locale, timeZone);
  const limited = Boolean(
    inaccessibleBefore || page?.firstInaccessiblePostTime,
  );
  const canReadNewer = !offline || !onLoadLatest || Boolean(savedNewerEdge);
  function readEdge(direction: TimelineDirection, postId: string) {
    cancelLatestJump();
    onReadEdge?.(direction, postId);
  }
  function gapMarker(postId: string) {
    const read = edgeReads[postId];
    const busy = edgeLoading(edgeReads);
    const description =
      read?.status === "error"
        ? historyPageError(locale, text.failed.older, read.reason)
        : read?.status === "loading"
          ? text.loading
          : text.gap;
    return (
      <PageEdge
        surface="history"
        className="timeline-gap"
        description={description}
        announce="status"
        failed={read?.status === "error"}
        loading={read?.status === "loading"}
        data-history-gap={offline ? undefined : postId}
      >
        {read?.status === "error" && (
          <HistoryPageAction
            label={workspaceCopy[locale].retry}
            description={description}
            disabled={offline}
            busy={busy}
            run={() => readEdge("older", postId)}
          />
        )}
      </PageEdge>
    );
  }
  function boundary(direction: TimelineDirection) {
    const edge = page?.[direction];
    if (!edge || edge.kind === "end") return null;
    const read =
      edge.kind === "more" && edgeReads[direction]?.postId === edge.postId
        ? edgeReads[direction]
        : undefined;
    const action =
      edge.kind === "more" &&
      onReadEdge &&
      (direction === "older" || canReadNewer)
        ? {
            label: direction === "older" ? text.readOlder : text.readNewer,
            busy: edgeLoading(edgeReads),
            run: () => readEdge(direction, edge.postId),
          }
        : undefined;
    const description =
      read?.status === "loading"
        ? text.loading
        : read?.status === "error"
          ? historyPageError(locale, text.failed[direction], read.reason)
          : action
            ? undefined
            : text[direction];
    return (
      <HistoryPageEdge
        direction={direction}
        locale={locale}
        description={description}
        loading={read?.status === "loading"}
        failed={read?.status === "error"}
        action={action}
      />
    );
  }
  const own = useContext(OwnPublishedPost);
  const feed: readonly TimelineMessage[] =
    messages ?? [...(page?.posts ?? [])].reverse();
  const ordered = own
    ? retainPostRows(feed, own.readings, {
        channelId,
        surface: "channel",
        route: own.route,
      })
    : feed;
  const live = useLiveUnread(unread, ordered);
  const first = page?.posts.find((p) => p.id === initialUnreadId);
  useLayoutEffect(() => {
    unread?.positionEntry(first ?? null);
  }, [unread, first]);
  const marker =
    manualUnreadId === undefined
      ? unread
        ? live.marker
        : initialUnreadId
      : manualUnreadId;
  const landedVisit = useRef<{
    channelId: string;
    unread: LiveUnread | undefined;
  } | null>(null);
  useLayoutEffect(() => {
    if (
      !visible ||
      !initialUnreadId ||
      manualUnreadId !== undefined ||
      marker !== initialUnreadId ||
      (landedVisit.current?.channelId === channelId &&
        landedVisit.current.unread === unread)
    )
      return;
    if (scroller.current?.scrollToUnread(initialUnreadId))
      landedVisit.current = { channelId, unread };
  }, [channelId, initialUnreadId, manualUnreadId, marker, unread, visible]);
  useLayoutEffect(() => {
    if (!unreadLanding) return;
    const first = ordered.find(
      (row) => !row.outgoing && unreadLanding.fresh.has(row.id),
    );
    if (
      unreadLanding.unread === unread &&
      first &&
      scroller.current?.focusUnread(first.id, true)
    )
      unread.dismissJump(unreadLanding.fresh);
    setUnreadLanding(undefined);
  }, [ordered, unread, unreadLanding]);

  useLayoutEffect(() => {
    if (!latestLanding || !latestJump.current) return;
    if (page?.posts.some(({ id }) => id === latestLanding))
      scroller.current?.jumpToEnd(
        document.activeElement === jumpButton.current,
        latestLanding,
      );
    latestJump.current = undefined;
    setJumping(false);
    setLatestLanding(undefined);
  }, [latestLanding, page]);

  const atLatest = page?.newer.kind === "end";
  const hasLater = !atLatest && (!offline || savedNewer);
  const fresh = Boolean(live.first) && !jumping;
  const showEndJump =
    visible && (fresh || jumping || (onLoadLatest && page?.posts.length));
  async function jumpToLatest() {
    if (!address && (atLatest || (offline && !savedNewer))) {
      scroller.current?.jumpToEnd(
        document.activeElement === jumpButton.current,
      );
      return;
    }
    if (!onLoadLatest || latestJump.current) return;
    const controller = new AbortController();
    latestJump.current = { controller, load: onLoadLatest };
    setJumping(true);
    const id = await onLoadLatest(controller.signal);
    if (controller.signal.aborted) return;
    if (id) setLatestLanding(id);
    else {
      latestJump.current = undefined;
      setJumping(false);
      onLatestError?.(text.latestFailed);
    }
  }
  async function jumpToUnread() {
    if (!unread) return;
    const { fresh } = unread.getSnapshot();
    if (!fresh.size) return;
    const mounted = ordered.filter((row) => !row.outgoing && fresh.has(row.id));
    const first = mounted[0];
    // When every older or same-time candidate is mounted, its DOM order
    // already reflects the committed timeline.
    const mountedIds = new Set(mounted.map(({ id }) => id));
    const missingEarlier =
      first &&
      [...fresh].some(
        ([id, stamp]) =>
          stamp.createAt <= first.createAt && !mountedIds.has(id),
      );
    if (first && !missingEarlier && scroller.current?.focusUnread(first.id))
      unread.dismissJump(fresh);
    else if (await onOpenUnread?.([...fresh.keys()]))
      setUnreadLanding({ unread, fresh });
  }
  const empty =
    page?.older.kind === "end" && page.newer.kind === "end" && !limited;
  return (
    <div
      className="channel-timeline"
      data-surface="message"
      data-hour12={time.clock.resolvedOptions().hour12 || undefined}
    >
      {offline && (
        <div className="timeline-status" role="status">
          {page ? text.savedOffline : text.offline}
        </div>
      )}
      <TimelineScroller
        ref={scroller}
        channelId={channelId}
        timeZone={time.timeZone}
        label={text.history}
        viewport={viewport}
        restoredPosition={restoredPosition}
        page={page}
        edgeReads={edgeReads}
        onPrepareEdge={onPrepareEdge}
        onAutoPage={onReadEdge}
        canReadNewer={canReadNewer}
        onScrollIntent={cancelLatestJump}
        messages={ordered}
        historical={!!page && page.newer.kind !== "end"}
        unread={unread}
        jump={
          <>
            <LiveUnreadStatus language={locale} count={live.count} />
            {showEndJump ? (
              <TimelineEndJump
                language={locale}
                mode={
                  fresh ? "jump" : offline && !atLatest ? "saved" : "latest"
                }
                pending={jumping}
                onlyAway={!fresh && !jumping && !hasLater}
                buttonRef={jumpButton}
                jump={fresh ? jumpToUnread : jumpToLatest}
              />
            ) : null}
          </>
        }
      >
        {limited && <div className="timeline-limit">{text.limited}</div>}
        {boundary("older")}
        {localNotice}
        <TimelineDays
          notices={personal.feed}
          messages={ordered}
          separateEvents={new Set([address?.anchorId, openThreadPostId])}
          groupStarts={new Set([marker, ...(page?.gapsBefore ?? [])])}
          eventJumpId={live.first}
          locale={locale}
          timeZone={timeZone}
          author={author}
          unknownDate={text.unknownDate}
        >
          {(post, continuation, hasContinuation, group) => (
            <Fragment key={post.localId ?? post.id}>
              {page?.gapsBefore?.includes(post.id) && gapMarker(post.id)}
              {post.id === marker && <LiveUnreadDivider language={locale} />}
              <TimelinePost
                post={post}
                eventGroup={group}
                continuation={continuation}
                hasContinuation={hasContinuation}
                addressed={
                  !address?.threadContext && address?.anchorId === post.id
                }
                focusable
                locale={locale}
                author={author}
                time={time.clock}
                titleDate={time.titleDate}
                menuDate={time}
                ownName={ownName}
                onOpenThread={onOpenThread}
                expanded={openThreadPostId === post.id}
                collapsedThreads={collapsedThreads}
              >
                {post.outgoing && renderOutgoing?.(post.outgoing)}
              </TimelinePost>
            </Fragment>
          )}
        </TimelineDays>
        {!ordered.length &&
          (waitingMessage !== undefined ? (
            <ReadingPaneLoading message={waitingMessage} />
          ) : (
            (page || !limited) && (
              <p className="timeline-empty">
                {!page ? text.cold : empty ? text.empty : text.partial}
              </p>
            )
          ))}
        {boundary("newer")}
      </TimelineScroller>
      <HistoricalPrivateMessage
        notices={personal.nearby}
        locale={locale}
        timeZone={timeZone}
      />
    </div>
  );
}
