import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { CustomSidebarCategories } from "./use-custom-sidebar-categories.ts";

type Point = { x: number; y: number };
type Motion = "touch" | "mouse";
type Source = {
  kind: "rooms" | "category";
  id: string;
  node: HTMLButtonElement;
  rooms: string[];
};
type Destination = {
  category: string;
  after: string | null;
  rooms: readonly string[];
  node: HTMLElement;
  edge?: "top" | "bottom";
};
type Candidate = {
  area: string;
  destination?: Destination;
  rejected?: boolean;
};
type Slot = {
  destination: Destination;
  next?: HTMLElement;
  unchanged: boolean;
};
type Drag = {
  source: Source;
  kind: "pointer" | "keyboard";
  candidate?: Candidate;
  lineTop?: number;
};
type Options = {
  lift: (id: string, node: HTMLButtonElement) => Source | null;
  didLift: (source: Source) => void;
  valid: (source: Source) => boolean;
  resolve: CustomSidebarCategories["dragDestination"];
  drop: (source: Source, destination: Destination, keyboard: boolean) => void;
  announce: (
    source: Source,
    candidate?: Candidate,
    cancelled?: boolean,
  ) => void;
};

const rowSelector = "button[data-sidebar-room-id]";
const headingSelector = "button[data-sidebar-move-category]";
const areaSelector = "[data-sidebar-drop-area]";
const touchHold = 450;
const scrollEdge = 28;

function point(event: PointerEvent): Point {
  return { x: event.clientX, y: event.clientY };
}

function moveGhost(ghost: HTMLElement | null, at: Point) {
  if (!ghost) return;
  ghost.style.left = `${at.x + 14}px`;
  ghost.style.top = `${at.y + 10}px`;
}

function rowUnder(target: EventTarget | null) {
  if (!(target instanceof Element)) return undefined;
  return target.closest<HTMLButtonElement>(rowSelector) ?? undefined;
}

function categorySlots(
  area: HTMLElement,
  source: Source,
  resolve: Options["resolve"],
): Slot[] | null {
  const id = area.dataset.sidebarDropArea;
  const target = id ? resolve(id, source.rooms) : null;
  if (!id || !target) return null;
  const { compatible, positioned, unchanged } = target;
  if (!positioned)
    return [
      {
        destination: {
          category: id,
          rooms: compatible,
          after: null,
          node: area,
        },
        unchanged: unchanged(null),
      },
    ];
  const moving = new Set(compatible);
  const visible = [
    ...area.querySelectorAll<HTMLButtonElement>(rowSelector),
  ].filter((row) => !moving.has(row.dataset.sidebarRoomId ?? ""));
  const heading = area.querySelector<HTMLElement>("[data-sidebar-category-id]");
  if (!heading) return [];
  return Array.from({ length: visible.length + 1 }, (_, index) => {
    const previous = visible[index - 1];
    const next = visible[index];
    const after = previous?.dataset.sidebarRoomId ?? null;
    const destination: Destination = {
      category: id,
      rooms: compatible,
      after,
      node: next ?? previous ?? heading,
      edge: next ? "top" : "bottom",
    };
    return { destination, next, unchanged: unchanged(after) };
  });
}

function categoryTarget(
  root: HTMLElement,
  source: Source,
  y: number,
  view: DOMRect,
): Candidate | undefined {
  const groups = [...root.querySelectorAll<HTMLElement>(areaSelector)].filter(
    (group) => group.querySelector(headingSelector),
  );
  const from = groups.findIndex((group) => group.contains(source.node));
  if (from < 0) return;
  const others = groups.filter((_, i) => i !== from);
  const next = others.findIndex((group) => {
    const box = group.getBoundingClientRect();
    return y < box.top + box.height / 2;
  });
  const to = next < 0 ? others.length : next;
  if (from === to) return;
  const node = groups[to];
  const category = node.dataset.sidebarDropArea;
  if (!category) return;
  const edge = to < from ? "top" : "bottom";
  const boundary = node.getBoundingClientRect()[edge];
  if (boundary < view.top || boundary > view.bottom) return;
  return {
    area: category,
    destination: {
      category,
      node,
      edge,
      after: null,
      rooms: [],
    },
  };
}

function pointerTarget(
  root: HTMLElement,
  source: Source,
  scroll: HTMLElement,
  at: Point,
  resolve: Options["resolve"],
): Candidate | undefined {
  const view = scroll.getBoundingClientRect();
  if (
    at.x < view.left ||
    at.x >= view.right ||
    at.y < view.top ||
    at.y >= view.bottom
  )
    return;
  if (source.kind === "category")
    return categoryTarget(root, source, at.y, view);
  const area = [...root.querySelectorAll<HTMLElement>(areaSelector)].find(
    (area) => {
      const { top, bottom } = area.getBoundingClientRect();
      return at.y >= top && at.y < bottom;
    },
  );
  const id = area?.dataset.sidebarDropArea;
  if (!area || !id) return;
  const slots = categorySlots(area, source, resolve);
  if (!slots) return { area: id, rejected: true };
  for (const item of slots) {
    if (item.next) {
      const { top, height } = item.next.getBoundingClientRect();
      if (at.y >= top + height / 2) continue;
    }
    return {
      area: id,
      destination: item.unchanged ? undefined : item.destination,
    };
  }
  return { area: id };
}

function keyboardTarget(
  root: HTMLElement,
  source: Source,
  previous: Destination | undefined,
  direction: -1 | 1,
  resolve: Options["resolve"],
) {
  const options = [...root.querySelectorAll<HTMLElement>(areaSelector)].flatMap(
    (area) =>
      (categorySlots(area, source, resolve) ?? []).flatMap((item) =>
        item.unchanged ? [] : [item.destination],
      ),
  );
  if (previous) {
    const index = options.findIndex(
      ({ category, after }) =>
        category === previous.category && after === previous.after,
    );
    if (index >= 0) return options[index + direction];
  }
  const from = source.node.getBoundingClientRect();
  const center = from.top + from.height / 2;
  if (direction < 0) options.reverse();
  return options.find(({ node, edge }) => {
    const box = node.getBoundingClientRect();
    const y = edge ? box[edge] : box.top + box.height / 2;
    return direction * (y - center) > 0;
  });
}

export function useSidebarDrag(
  root: RefObject<HTMLElement | null>,
  options: Options,
) {
  const current = useRef(options);
  const [drag, redraw] = useState<Drag>();
  const ghost = useRef<HTMLDivElement>(null);
  const pointer = useRef<Point>(undefined);
  const rendered = useRef<Drag>(undefined);
  const refreshCategory = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    current.current = options;
    rendered.current = drag;
    if (pointer.current) moveGhost(ghost.current, pointer.current);
    if (drag?.source.kind === "category") refreshCategory.current?.();
  });

  useLayoutEffect(() => {
    const list = root.current;
    const scroll = list?.closest<HTMLElement>(".channels-pane-body");
    if (!list || !scroll) return;
    type Pending = {
      id: number;
      start: Point;
      last: Point;
      motion: Motion;
      source: Source;
      touch?: number;
    };
    let waiting: Pending | undefined;
    let active: Drag | undefined;
    let scrollFrame = 0;
    let suppressClick = false;
    let suppressSpace = false;

    function lineTop(target?: Destination) {
      return target?.edge && list
        ? target.node.getBoundingClientRect()[target.edge] -
            list.getBoundingClientRect().top -
            1
        : undefined;
    }

    function publish(next: Drag | undefined) {
      if (next) next.lineTop = lineTop(next.candidate?.destination);
      const previous = active;
      active = next;
      // Keep the latest drop data, but only redraw the list when its feedback changes.
      if (
        next?.kind === "pointer" &&
        previous?.source === next.source &&
        previous.candidate?.area === next.candidate?.area &&
        previous.candidate?.rejected === next.candidate?.rejected &&
        previous.candidate?.destination?.node ===
          next.candidate?.destination?.node &&
        previous.candidate?.destination?.edge ===
          next.candidate?.destination?.edge &&
        previous.lineTop === next.lineTop
      )
        return false;
      redraw(next);
      return true;
    }

    function stopWaiting() {
      window.clearTimeout(waiting?.touch);
      waiting = undefined;
    }

    function cancelPress() {
      if (waiting?.source.kind === "category") suppressClick = true;
      stopWaiting();
    }

    function start(source: Source, kind: Drag["kind"]) {
      if (!source.node.isConnected || !current.current.valid(source))
        return false;
      current.current.didLift(source);
      publish({ source, kind });
      current.current.announce(source);
      return true;
    }

    function end(
      candidate?: Candidate,
      cancelled = false,
      discardClick = true,
    ) {
      const done = active;
      stopWaiting();
      window.cancelAnimationFrame(scrollFrame);
      if (!done) return;
      pointer.current = undefined;
      publish(undefined);
      suppressClick = discardClick && done.kind === "pointer";
      if (
        candidate?.destination?.node.isConnected &&
        current.current.valid(done.source)
      ) {
        current.current.drop(
          done.source,
          candidate.destination,
          done.kind === "keyboard",
        );
      } else if (cancelled || done.kind === "pointer") {
        current.current.announce(done.source, candidate, true);
      }
    }

    function wheelAt(at: Point) {
      window.cancelAnimationFrame(scrollFrame);
      const box = scroll?.getBoundingClientRect();
      if (
        !scroll ||
        !box ||
        at.x < box.left ||
        at.x >= box.right ||
        at.y < box.top ||
        at.y >= box.bottom
      )
        return;
      const speed =
        at.y < box.top + scrollEdge
          ? -8
          : at.y > box.bottom - scrollEdge
            ? 8
            : 0;
      if (!speed) return;
      scrollFrame = window.requestAnimationFrame(() => {
        if (active?.kind !== "pointer") return;
        const previous = scroll.scrollTop;
        scroll.scrollTop += speed;
        if (scroll.scrollTop !== previous) updatePointer(at);
      });
    }

    function updatePointer(at: Point, refreshOnly = false) {
      if (active?.kind !== "pointer" || !list || !scroll) return;
      if (!current.current.valid(active.source)) return end(undefined, true);
      const candidate = pointerTarget(
        list,
        active.source,
        scroll,
        at,
        current.current.resolve,
      );
      pointer.current = at;
      const changed = publish({ ...active, candidate });
      if (!refreshOnly) moveGhost(ghost.current, at);
      if (changed || !refreshOnly) wheelAt(at);
    }

    function refreshBoundary() {
      if (active?.source.kind === "category" && pointer.current)
        updatePointer(pointer.current, true);
    }

    // The document tooltip handler consumes Escape when Tab reveals a clipped label.
    // Cancel first, then let that same key dismiss the tooltip.
    function cancelPointerDrag(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (active?.kind === "pointer") {
        event.preventDefault();
        cancel();
      } else cancelPress();
    }

    function pointerDown(event: PointerEvent) {
      if (event.defaultPrevented) return;
      if (active?.kind === "keyboard") end(undefined, true);
      suppressClick = false;
      if (event.button !== 0 || !event.isPrimary || waiting || active) return;
      const heading =
        event.pointerType === "mouse" && event.target instanceof Element
          ? event.target.closest<HTMLButtonElement>(headingSelector)
          : null;
      const node = heading ?? rowUnder(event.target);
      const id =
        node?.dataset.sidebarMoveCategory ?? node?.dataset.sidebarRoomId;
      if (!node || !id || !list?.contains(node)) return;
      const source: Source | null = heading
        ? { kind: "category", id, node, rooms: [] }
        : current.current.lift(id, node);
      if (!source) return;
      const at = point(event);
      const motion = event.pointerType === "touch" ? "touch" : "mouse";
      const pending: Pending = {
        id: event.pointerId,
        source,
        start: at,
        last: at,
        motion,
      };
      waiting = pending;
      if (motion === "touch") {
        pending.touch = window.setTimeout(() => {
          if (waiting !== pending) return;
          if (start(source, "pointer")) updatePointer(pending.last);
          else stopWaiting();
        }, touchHold);
      }
    }

    function pointerMove(event: PointerEvent) {
      if (!waiting || waiting.id !== event.pointerId) return;
      // With multiple mouse buttons the browser sends pointerup only for the last release.
      if (waiting.source.kind === "category" && event.buttons !== 1)
        return cancel();
      const at = point(event);
      waiting.last = at;
      if (!active) {
        const distance = Math.hypot(
          at.x - waiting.start.x,
          at.y - waiting.start.y,
        );
        if (waiting.motion === "touch") {
          if (distance > 8) stopWaiting();
          return;
        }
        if (distance < 5) return;
        if (!start(waiting.source, "pointer")) return cancelPress();
      }
      event.preventDefault();
      updatePointer(at);
    }

    function pointerUp(event: PointerEvent) {
      if (waiting?.id !== event.pointerId) return;
      if (
        waiting.source.kind === "category" &&
        (event.button !== 0 ||
          !(event.target instanceof Node && scroll?.contains(event.target)))
      )
        return cancel();
      if (active?.kind === "pointer" && list && scroll) {
        const target = pointerTarget(
          list,
          active.source,
          scroll,
          point(event),
          current.current.resolve,
        );
        const category = active.source.kind === "category";
        const shown = (category ? rendered.current : active)?.candidate
          ?.destination;
        const landed = target?.destination;
        const same =
          shown &&
          landed &&
          (!category || rendered.current?.lineTop === lineTop(landed)) &&
          shown.category === landed.category &&
          shown.after === landed.after &&
          shown.edge === landed.edge &&
          shown.rooms.length === landed.rooms.length &&
          shown.rooms.every((room, index) => room === landed.rooms[index]);
        end(same ? target : undefined);
      } else stopWaiting();
    }

    function pointerCancel(event: PointerEvent) {
      if (waiting?.id === event.pointerId) end(undefined, true);
    }

    function cancel() {
      if (active) end(undefined, true);
      else cancelPress();
    }

    function touchMove(event: TouchEvent) {
      if (active?.kind === "pointer" && waiting?.motion === "touch")
        event.preventDefault();
    }

    function click(event: MouseEvent) {
      if (!suppressClick || event.detail === 0) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }

    function keyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || !list) return;
      if (!active) {
        if (
          event.key !== " " ||
          event.repeat ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        )
          return;
        const node = rowUnder(event.target);
        const id = node?.dataset.sidebarRoomId;
        if (!node || !id || !list.contains(node)) return;
        const source = current.current.lift(id, node);
        if (!source || !start(source, "keyboard")) return;
        stopWaiting();
      } else if (
        event.key === "Escape" ||
        (event.key === "Tab" && active.kind === "keyboard")
      ) {
        cancel();
      } else if (active.kind !== "keyboard") return;
      else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        const destination = keyboardTarget(
          list,
          active.source,
          active.candidate?.destination,
          event.key === "ArrowUp" ? -1 : 1,
          current.current.resolve,
        );
        if (destination) {
          destination.node.scrollIntoView({ block: "nearest" });
          const candidate = { area: destination.category, destination };
          publish({ ...active, candidate });
          current.current.announce(active.source, candidate);
        }
      } else if (
        event.key === "Enter" ||
        (event.key === " " && !event.repeat)
      ) {
        end(active.candidate, !active.candidate);
      } else if (event.key !== " ") return;
      if (event.key === " ") suppressSpace = true;
      event.preventDefault();
      event.stopPropagation();
    }

    function keyUp(event: KeyboardEvent) {
      if (event.key === " " && suppressSpace) {
        suppressSpace = false;
        event.preventDefault();
      }
    }

    function focusChange(event: FocusEvent) {
      if (
        waiting?.source.kind === "category" &&
        event.target instanceof Element &&
        event.target.closest("dialog[open]")
      )
        return cancel();
      if (active?.kind === "keyboard" && event.target !== active.source.node)
        cancel();
    }

    const listeners = new AbortController();
    const signal = listeners.signal;
    document.addEventListener("pointerdown", pointerDown, {
      signal,
      capture: true,
    });
    window.addEventListener("pointermove", pointerMove, {
      signal,
      passive: false,
    });
    window.addEventListener("pointerup", pointerUp, { signal });
    window.addEventListener("pointercancel", pointerCancel, { signal });
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener("keydown", cancelPointerDrag, {
      signal,
      capture: true,
    });
    refreshCategory.current = refreshBoundary;
    scroll.addEventListener("scroll", refreshBoundary, { signal });
    list.addEventListener("touchmove", touchMove, { signal, passive: false });
    document.addEventListener("click", click, { signal, capture: true });
    document.addEventListener("keydown", keyDown, { signal, capture: true });
    document.addEventListener("keyup", keyUp, { signal, capture: true });
    document.addEventListener("focusin", focusChange, { signal });
    return () => {
      refreshCategory.current = undefined;
      listeners.abort();
      stopWaiting();
      window.cancelAnimationFrame(scrollFrame);
    };
  }, [root]);

  const draggingCategory = drag?.source.kind === "category";
  useLayoutEffect(() => {
    const list = root.current;
    const scroll = list?.closest(".channels-pane-body");
    if (!draggingCategory || !list || !scroll) return;
    const sizes = new ResizeObserver(() => refreshCategory.current?.());
    sizes.observe(list);
    sizes.observe(scroll);
    return () => sizes.disconnect();
  }, [draggingCategory, root]);

  return { drag, ghost };
}
