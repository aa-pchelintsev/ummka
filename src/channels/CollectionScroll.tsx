import {
  Component,
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
} from "react";

type Props = {
  pane: RefObject<HTMLElement | null>;
  label: string;
  tab?: { prefix: string; selected: string };
  children: ReactNode;
  pins?: boolean;
  preserveLeading?: boolean;
  ownRemoval?: () => boolean;
  keepTop?: boolean;
};
type Anchor = { id: string; offset: number };
type RowPlace = { id: string; y: number };
type Snapshot = {
  rows: RowPlace[];
  leading?: { order: NodeListOf<HTMLButtonElement>; index: number; y: number };
  focused: HTMLButtonElement | null;
  index: number;
};
export type CollectionReadingPlace = {
  scroll: number;
  anchor?: Anchor;
  nearby?: Anchor[];
  focusedId?: string;
};

export type CollectionReading = {
  currentId?: string;
  place?: CollectionReadingPlace;
  attach(pane: HTMLElement): () => void;
  anchor(): string | undefined;
};

const rowSelector = "[data-collection-post]";
const postRow = (pane: HTMLElement, id: string) =>
  pane.querySelector<HTMLButtonElement>(
    `[data-collection-post="${CSS.escape(id)}"]`,
  );

function firstVisibleRow(rows: NodeListOf<HTMLButtonElement>, top: number) {
  let first = 0;
  let end = rows.length;
  while (first < end) {
    const middle = first + Math.floor((end - first) / 2);
    if (rows[middle].getBoundingClientRect().bottom <= top) first = middle + 1;
    else end = middle;
  }
  return first;
}

export function collectionReadingPlace(
  pane: HTMLElement,
): CollectionReadingPlace {
  const rows = pane.querySelectorAll<HTMLButtonElement>(rowSelector);
  const top = pane.getBoundingClientRect().top;
  const first = firstVisibleRow(rows, top);
  const active = document.activeElement;
  const anchors: Anchor[] = [];
  for (const index of [first, first - 1, first + 1, first - 2, first + 2]) {
    const row = rows[index];
    if (row?.dataset.collectionPost)
      anchors.push({
        id: row.dataset.collectionPost,
        offset: row.getBoundingClientRect().top - top,
      });
  }
  const [anchor, ...nearby] = anchors;
  return {
    scroll: pane.scrollTop,
    anchor,
    nearby,
    focusedId:
      active instanceof HTMLButtonElement && pane.contains(active)
        ? (active.dataset.collectionPost ?? active.dataset.collectionRemove)
        : undefined,
  };
}

export function restoreCollectionReadingPlace(
  pane: HTMLElement | null,
  place: CollectionReadingPlace | undefined,
  focus = true,
) {
  if (!pane || !place) return false;
  pane.scrollTop = place.scroll;
  let anchor: HTMLButtonElement | null = null;
  for (const point of [place.anchor, ...(place.nearby ?? [])]) {
    if (!point) continue;
    anchor = postRow(pane, point.id);
    if (!anchor) continue;
    pane.scrollTop +=
      anchor.getBoundingClientRect().top -
      pane.getBoundingClientRect().top -
      point.offset;
    break;
  }
  const row = (place.focusedId && postRow(pane, place.focusedId)) || anchor;
  if (focus) row?.focus({ preventScroll: true });
  return Boolean(row);
}

export function collectionRowOffset(
  button: HTMLElement,
  pane: HTMLElement | null,
) {
  return pane
    ? button.getBoundingClientRect().top - pane.getBoundingClientRect().top
    : undefined;
}

export function restoreCollectionRow(
  pane: HTMLElement | null,
  previous: {
    id: string;
    scroll: number;
    offset?: number;
    neighbor?: number;
    openingOrder?: readonly string[];
  } | null,
  notice?: HTMLElement | null,
) {
  if (!pane || !previous) return false;
  const exact = postRow(pane, previous.id);
  const rows =
    !exact && (previous.neighbor !== undefined || previous.openingOrder)
      ? pane.querySelectorAll<HTMLButtonElement>(rowSelector)
      : null;
  let row = exact;
  if (rows) {
    // Resolve against mounted rows. The list may still have been loading on Back.
    const ids = previous.openingOrder;
    const index = ids?.indexOf(previous.id) ?? -1;
    if (ids && index >= 0) {
      const byId = new Map(
        Array.from(rows, (node) => [node.dataset.collectionPost, node]),
      );
      for (let d = 1; !row && d < ids.length; d++)
        row = byId.get(ids[index + d]) ?? byId.get(ids[index - d]) ?? null;
    }
    row ??= rows.item(
      Math.min(previous.neighbor ?? Math.max(0, index), rows.length - 1),
    );
  }
  if (!row) {
    const empty =
      rows &&
      pane.querySelector<HTMLElement>(".panel-state--empty h3[tabindex]");
    empty?.focus({ preventScroll: true });
    return Boolean(empty);
  }
  pane.scrollTop = previous.scroll;
  const bounds = pane.getBoundingClientRect();
  if (exact && previous.offset !== undefined)
    pane.scrollTop +=
      row.getBoundingClientRect().top - bounds.top - previous.offset;
  const box = row.getBoundingClientRect();
  row.focus({ preventScroll: true });
  const top = Math.max(
    bounds.top,
    notice?.getBoundingClientRect().bottom ?? bounds.top,
  );
  if (notice)
    pane.scrollTop +=
      box.top < top ? box.top - top : Math.max(0, box.bottom - bounds.bottom);
  else if (box.top < top || box.bottom > bounds.bottom)
    row.scrollIntoView({ block: "nearest" });
  return true;
}

export function observeCollectionEdge(
  root: HTMLElement | null,
  edge: HTMLElement | null,
  load: () => void,
) {
  if (!edge) return;
  // Start a viewport early. For a short page, wait until the reader
  // covers half the remaining distance before requesting another one.
  const remaining = root
    ? edge.getBoundingClientRect().top - root.getBoundingClientRect().bottom
    : 0;
  const ahead = Math.min(root?.clientHeight ?? 0, Math.max(0, remaining) / 2);
  let active = true;
  const observer = new IntersectionObserver(
    (entries) => {
      if (!active) return;
      if (
        entries.some(
          (entry) => entry.isIntersecting && entry.intersectionRatio > 0,
        )
      )
        load();
    },
    { root, rootMargin: `0px 0px ${ahead}px`, threshold: 0.01 },
  );
  observer.observe(edge);
  return () => {
    // Events queued before disconnect can arrive after the pane stops paging.
    active = false;
    observer.disconnect();
  };
}

export function useCollectionPaging(
  model: { load(beforeAppend?: (count: number) => void): unknown },
  items: readonly { id: string }[],
  status: string,
  list: RefObject<HTMLElement | null>,
  edge: RefObject<HTMLButtonElement | null>,
  heading: RefObject<HTMLHeadingElement | null>,
) {
  const focusedPage = useRef<number | null>(null);
  const readNext = useCallback(() => {
    if (edge.current && document.activeElement === edge.current)
      focusedPage.current = items.length;
    void model.load((count) => {
      // The first page may change while this request waits behind a refresh.
      if (focusedPage.current !== null) focusedPage.current = count;
    });
  }, [model, items.length, edge]);
  useLayoutEffect(() => {
    const index = focusedPage.current;
    if (index === null || status === "loading") return;
    focusedPage.current = null;
    if (
      document.activeElement !== document.body &&
      document.activeElement !== edge.current
    )
      return;
    const fresh = items[index];
    const row =
      fresh &&
      list.current?.querySelector<HTMLButtonElement>(
        `[data-collection-post="${CSS.escape(fresh.id)}"]`,
      );
    (row ?? edge.current ?? heading.current)?.focus({ preventScroll: true });
  }, [items, status, list, edge, heading]);
  return readNext;
}

export function useCollectionReading(
  pane: RefObject<HTMLElement | null>,
  heading: RefObject<HTMLHeadingElement | null>,
  restore: RefObject<Parameters<typeof restoreCollectionRow>[1]>,
  reading: CollectionReading | undefined,
  pending = false,
) {
  const openingPlace = useRef(reading?.place);
  const initialFocus = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (pending) {
      initialFocus.current ??= active;
      return;
    }
    if (
      (initialFocus.current &&
        active !== initialFocus.current &&
        active !== document.body) ||
      pane.current
        ?.closest(".mentions-pane")
        ?.querySelector(".activity-tabs")
        ?.contains(document.activeElement)
    ) {
      restoreCollectionReadingPlace(pane.current, openingPlace.current, false);
      return;
    }
    if (restoreCollectionRow(pane.current, restore.current))
      restore.current = null;
    else if (
      restore.current ||
      !restoreCollectionReadingPlace(pane.current, openingPlace.current)
    )
      heading.current?.focus();
  }, [pane, heading, restore, pending]);
  useLayoutEffect(() => {
    if (pane.current && reading) return reading.attach(pane.current);
  }, [pane, reading]);
}

export class CollectionScroll extends Component<Props> {
  private waitingHeading: HTMLElement | null = null;
  // Capture the reading position before React changes row or status heights.
  getSnapshotBeforeUpdate(old: Props): Snapshot {
    const pane = this.props.pane.current;
    const active = document.activeElement;
    const focused =
      active instanceof HTMLButtonElement &&
      pane?.contains(active) &&
      (active.matches("[data-collection-post], [data-collection-retry]") ||
        (this.props.pins && active.hasAttribute("data-collection-remove")))
        ? active
        : null;
    const rows = pane?.querySelectorAll<HTMLButtonElement>(rowSelector);
    const id =
      focused?.dataset.collectionPost ?? focused?.dataset.collectionRemove;
    const index =
      id && rows
        ? Array.from(rows).findIndex((row) => row.dataset.collectionPost === id)
        : -1;
    if (!pane?.clientHeight || (pane.scrollTop <= 1 && !old.keepTop))
      return { rows: [], focused, index };
    const bounds = pane.getBoundingClientRect();
    if (!rows) return { rows: [], focused, index };
    const first = firstVisibleRow(rows, bounds.top);
    if (old.preserveLeading && !this.props.ownRemoval?.()) {
      const row = rows[first];
      return {
        rows: [],
        focused,
        index,
        leading: row
          ? { order: rows, index: first, y: row.getBoundingClientRect().top }
          : undefined,
      };
    }
    const whole: RowPlace[] = [];
    const clipped: RowPlace[] = [];
    for (let n = first; n < rows.length; n++) {
      const row = rows[n],
        box = row.getBoundingClientRect();
      if (box.top >= bounds.bottom) break;
      const id = row.dataset.collectionPost;
      if (!id) continue;
      const places =
        box.top >= bounds.top && box.bottom <= bounds.bottom ? whole : clipped;
      places.push({ id, y: box.top });
    }
    // If the first fully visible message is removed, keep the next one in place.
    // A message clipped above the viewport would anchor the opposite side of the removal.
    return { rows: [...whole, ...clipped], focused, index };
  }
  componentDidUpdate(_props: Props, _state: unknown, previous: Snapshot) {
    const pane = this.props.pane.current;
    if (!pane) return;
    let surviving: HTMLElement | null = null;
    for (const place of previous.rows) {
      const row = postRow(pane, place.id);
      if (row) {
        pane.scrollTop += row.getBoundingClientRect().top - place.y;
        surviving = row;
        break;
      }
    }
    const leading = previous.leading;
    if (leading) {
      // These are keyed rows from the old DOM. Scan the old order without
      // measuring each row, preferring the previous row on equal distance.
      const { order, index, y } = leading;
      for (
        let distance = 0;
        index - distance >= 0 || index + distance < order.length;
        distance++
      ) {
        const before = order[index - distance];
        const after = order[index + distance];
        if (before && pane.contains(before)) surviving = before;
        else if (after && pane.contains(after)) surviving = after;
        if (surviving) break;
      }
      if (surviving)
        pane.scrollTop += surviving.getBoundingClientRect().top - y;
      else if (pane.querySelector(rowSelector)) pane.scrollTop = 0;
    }
    if (this.waitingHeading) {
      const target = pane.querySelector<HTMLElement>(
        "[data-collection-post], .panel-state--empty h3[tabindex], [data-collection-retry]",
      );
      if (this.waitingHeading !== document.activeElement)
        this.waitingHeading = null;
      else if (target) {
        this.waitingHeading = null;
        target.focus({ preventScroll: true });
      }
    }
    if (
      previous.focused &&
      !previous.focused.isConnected &&
      document.activeElement === document.body
    ) {
      const removedAction = previous.focused.dataset.collectionRemove;
      const same = removedAction && postRow(pane, removedAction);
      const rows = pane.querySelectorAll<HTMLElement>(rowSelector);
      const neighbor =
        previous.index < 0
          ? undefined
          : rows[Math.min(previous.index, rows.length - 1)];
      const nextAction =
        removedAction && !same && neighbor?.dataset.collectionPost
          ? pane.querySelector<HTMLButtonElement>(
              `[data-collection-remove="${CSS.escape(neighbor.dataset.collectionPost)}"]:not(:disabled)`,
            )
          : null;
      const target =
        (same || nextAction || neighbor) ??
        surviving ??
        rows[0] ??
        pane.querySelector<HTMLElement>("[data-collection-page]:enabled") ??
        pane.querySelector<HTMLElement>(".panel-state--empty h3[tabindex]");
      const heading = pane.closest("aside")?.querySelector("h2") ?? null;
      if (!target && pane.querySelector(".panel-state--pending"))
        this.waitingHeading = heading;
      (target ?? heading)?.focus({ preventScroll: true });
    }
  }
  render() {
    return (
      <section
        ref={this.props.pane}
        data-update-content
        className="channels-pane-body collection-rows"
        role={this.props.tab ? "tabpanel" : undefined}
        id={this.props.tab ? `${this.props.tab.prefix}-page` : undefined}
        aria-labelledby={
          this.props.tab
            ? `${this.props.tab.prefix}-${this.props.tab.selected}`
            : undefined
        }
        aria-label={this.props.tab ? undefined : this.props.label}
        tabIndex={0}
      >
        {this.props.children}
      </section>
    );
  }
}
