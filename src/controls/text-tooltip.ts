const attribute = "data-tooltip";
const overflowAttribute = "data-tooltip-overflow";
const triggerAttribute = "data-tooltip-trigger";
const selector = "[data-tooltip]";
const openDelay = 500;
const closeDelay = 100;
const warmDuration = 300;
const edge = 8;
const gap = 6;
const tooltipSources = new WeakMap<Element, HTMLElement>();
const sourceActivity = new WeakMap<HTMLElement, (active: boolean) => void>();

export function observeTextTooltipActivity(
  source: HTMLElement,
  change: (active: boolean) => void,
) {
  sourceActivity.set(source, change);
  return () => {
    sourceActivity.delete(source);
  };
}

export function isTextTooltipWithin(
  target: EventTarget | null,
  ...boundaries: (HTMLElement | null)[]
) {
  const tooltip =
    target instanceof Element ? target.closest(".text-tooltip") : null;
  const source = tooltip && tooltipSources.get(tooltip);
  return Boolean(
    source && boundaries.some((boundary) => boundary?.contains(source)),
  );
}

function anchor(node: EventTarget | null) {
  return node instanceof Element ? node.closest<HTMLElement>(selector) : null;
}

function hint(source: HTMLElement) {
  const text = source.getAttribute(attribute);
  if (!text) return text;
  const match = source.getAttribute(overflowAttribute);
  if (match === null) return text;
  const clipped = match ? source.querySelector<HTMLElement>(match) : source;
  return clipped && clipped.scrollWidth > clipped.clientWidth ? text : null;
}

/** One hint per app window, including its modal surfaces. */
export function observeTextTooltips(target: Window) {
  const { document } = target;
  const tip = document.createElement("div");
  tip.className = "text-tooltip";
  const passThrough =
    target.matchMedia?.("(any-pointer: coarse)").matches ?? false;
  tip.toggleAttribute("data-tooltip-pass-through", passThrough);
  tip.hidden = true;
  tip.setAttribute("role", "tooltip");
  // The control supplies its accessible name or description independently.
  tip.setAttribute("aria-hidden", "true");
  const content = document.createElement("div");
  content.className = "text-tooltip__content";
  content.tabIndex = -1;
  tip.append(content);
  document.body.append(tip);

  const lifetime = new AbortController();
  const { signal } = lifetime;
  let nativeScrollOrigin: Element | null = null;
  // Keep the content click from taking focus and leave the native gutter alone.
  tip.addEventListener(
    "mousedown",
    (event) => {
      const x = event.clientX - content.getBoundingClientRect().left;
      const inContent =
        x >= content.clientLeft && x < content.clientLeft + content.clientWidth;
      if (
        event.target === content &&
        !inContent &&
        content.scrollHeight > content.clientHeight
      )
        nativeScrollOrigin = document.activeElement ?? document.body;
      else event.preventDefault();
    },
    { signal },
  );
  let source: HTMLElement | null = null;
  let suppressed: HTMLElement | null = null;
  let pointerY = 0;
  let shownAtY = 0;
  let pending = 0;
  let leaving = 0;
  let warmUntil = 0;
  let overTip = false;
  let deferredHover: HTMLElement | null = null;
  let coveredMousePress = false;
  let touchTarget: HTMLElement | null = null;
  let focusFrame: number | null = null;
  let viewportFrame: number | null = null;
  const shown = () => !tip.hidden;
  const keyboard = () => tip.getAttribute(triggerAttribute) === "keyboard";
  const observer = new MutationObserver((changes) => {
    if (!source) return;
    if (!source.isConnected || !source.getClientRects().length) {
      hide();
      return;
    }
    const dividerMoved = changes.some(
      (change) =>
        change.target === source && change.attributeName === "aria-valuenow",
    );
    if (
      !pending &&
      (dividerMoved || hint(source) !== (shown() ? content.textContent : ""))
    )
      show(source);
  });

  function hide() {
    const previous = source;
    target.clearTimeout(pending);
    pending = 0;
    target.clearTimeout(leaving);
    if (focusFrame !== null) target.cancelAnimationFrame(focusFrame);
    focusFrame = null;
    if (viewportFrame !== null) {
      target.cancelAnimationFrame(viewportFrame);
      viewportFrame = null;
    }
    tooltipSources.delete(tip);
    if (shown()) {
      tip.hidden = true;
      warmUntil = target.performance.now() + warmDuration;
    }
    source = null;
    overTip = false;
    nativeScrollOrigin = null;
    tip.removeAttribute(triggerAttribute);
    observer.disconnect();
    if (previous) sourceActivity.get(previous)?.(false);
  }

  function show(next: HTMLElement) {
    if (source !== next || !next.isConnected) return;
    const text = hint(next);
    if (text === null) {
      hide();
      return;
    }
    if (text === "") {
      tip.hidden = true;
      tooltipSources.delete(tip);
      return;
    }
    const scrollTop = shown() ? content.scrollTop : 0;
    if (!shown()) shownAtY = pointerY;
    const host = next.closest("dialog[open]") ?? document.body;
    if (tip.parentElement !== host) host.append(tip);
    content.textContent = text;
    tip.hidden = false;
    tooltipSources.set(tip, next);
    const viewport = target.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const right =
      left + (viewport?.width ?? document.documentElement.clientWidth);
    const bottom = top + (viewport?.height ?? target.innerHeight);
    tip.style.maxWidth = `${Math.min(280, right - left - 2 * edge)}px`;
    content.style.maxHeight = "";
    const rect = next.getBoundingClientRect();
    tip.style.padding = "0";
    if (next.dataset.tooltipPlacement === "side") {
      const roomLeft = rect.left - left - edge - gap;
      const roomRight = right - rect.right - edge - gap;
      const placeRight = roomRight >= roomLeft;
      const room = Math.max(roomLeft, roomRight);
      const verticalRoom = bottom - top - 2 * edge;
      if (room <= 0 || verticalRoom <= 0) {
        hide();
        return;
      }
      tip.style.maxWidth = `${Math.min(280, room) + gap}px`;
      // Include the gap between the grip and content in the hover area.
      tip.style[placeRight ? "paddingLeft" : "paddingRight"] = `${gap}px`;
      content.style.maxHeight = `${verticalRoom}px`;
      content.scrollTop = scrollTop;
      const y = keyboard() ? (rect.top + rect.bottom) / 2 : shownAtY;
      const height = tip.offsetHeight;
      tip.style.left = `${placeRight ? rect.right : rect.left - tip.offsetWidth}px`;
      tip.style.top = `${Math.max(top + edge, Math.min(y - height / 2, bottom - edge - height))}px`;
      return;
    }
    const above = rect.top - top - edge - gap;
    const below = bottom - rect.bottom - edge - gap;
    const natural = content.offsetHeight;
    const up = natural <= above || (natural > below && above > below);
    const room = up ? above : below;
    if (room <= 0) {
      hide();
      return;
    }
    content.style.maxHeight = `${room}px`;
    content.scrollTop = scrollTop;
    // Keep the visual gap inside the hover area of the tooltip.
    tip.style.paddingTop = up ? "0px" : `${gap}px`;
    tip.style.paddingBottom = up ? `${gap}px` : "0px";
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const x = (rect.left + rect.right - width) / 2;
    tip.style.left = `${Math.max(left + edge, Math.min(x, right - edge - width))}px`;
    tip.style.top = `${up ? rect.top - height : rect.bottom}px`;
  }

  function request(
    next: HTMLElement | null,
    trigger: "mouse" | "keyboard" | "touch" = "mouse",
  ) {
    target.clearTimeout(leaving);
    const immediate = trigger !== "mouse";
    if (next && next === source) {
      const side = next.dataset.tooltipPlacement === "side";
      const focused = keyboard();
      if (side && focused && !immediate) return;
      const moveToFocus = side && immediate && !focused;
      tip.setAttribute(triggerAttribute, trigger);
      if (immediate && (!shown() || moveToFocus)) {
        target.clearTimeout(pending);
        pending = 0;
        show(next);
      }
      return;
    }
    // An empty hint can gain text while its source is still hovered or focused.
    const fits = next && hint(next) === null;
    if (fits && !immediate && keyboard()) return;
    if (!next || next === suppressed || fits) {
      if (shown()) leaving = target.setTimeout(hide, closeDelay);
      else hide();
      return;
    }
    hide();
    source = next;
    sourceActivity.get(next)?.(true);
    tip.setAttribute(triggerAttribute, trigger);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [attribute, "hidden", "open"],
    });
    if (next.dataset.tooltipPlacement === "side")
      observer.observe(next, { attributeFilter: ["aria-valuenow"] });
    if (immediate || target.performance.now() < warmUntil) show(next);
    else
      pending = target.setTimeout(() => {
        pending = 0;
        show(next);
      }, openDelay);
  }

  function containsPoint(node: HTMLElement, { clientX, clientY }: MouseEvent) {
    if (!shown()) return false;
    const { left, right, top, bottom } = node.getBoundingClientRect();
    return (
      clientX >= left && clientX < right && clientY >= top && clientY < bottom
    );
  }
  function followMouse(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    pointerY = event.clientY;
    overTip =
      (event.target instanceof Node && tip.contains(event.target)) ||
      containsPoint(tip, event);
    if (overTip) target.clearTimeout(leaving);
    else {
      const next = anchor(event.target);
      // Wait until release to start the hover delay over a drop target.
      deferredHover = event.buttons ? next : null;
      if (event.buttons) return;
      if (next || !keyboard()) request(next);
    }
  }
  document.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType !== "mouse") return;
      pointerY = event.clientY;
      if (event.buttons || overTip !== containsPoint(tip, event))
        followMouse(event);
    },
    { signal, passive: true },
  );
  document.addEventListener("pointerover", followMouse, { signal });
  document.addEventListener(
    "pointerout",
    (event) => {
      if (event.pointerType !== "mouse") return;
      const next = anchor(event.relatedTarget);
      if (next !== suppressed) suppressed = null;
      if (
        (event.relatedTarget instanceof Node &&
          tip.contains(event.relatedTarget)) ||
        containsPoint(tip, event)
      )
        return;
      if (!next && source && !keyboard()) request(null);
    },
    { signal },
  );
  if (passThrough)
    document.addEventListener(
      "wheel",
      (event) => {
        if (
          event.ctrlKey ||
          !event.cancelable ||
          !containsPoint(content, event) ||
          content.scrollHeight <= content.clientHeight ||
          !event.deltaY
        )
          return;
        const unit =
          event.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? Number.parseFloat(target.getComputedStyle(content).lineHeight)
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
              ? content.clientHeight
              : 1;
        event.preventDefault();
        content.scrollTop += event.deltaY * unit;
      },
      { signal, capture: true, passive: false },
    );
  document.addEventListener(
    "focusin",
    (event) => {
      if (nativeScrollOrigin && event.target === content) {
        if (
          nativeScrollOrigin instanceof HTMLElement ||
          nativeScrollOrigin instanceof SVGElement
        )
          nativeScrollOrigin.focus({ preventScroll: true });
        if (document.activeElement === content) content.blur();
        nativeScrollOrigin = null;
        return;
      }
      if (event.target === nativeScrollOrigin) return;
      if (!document.documentElement.hasAttribute("data-keyboard-navigation"))
        return;
      if (
        event.target instanceof Element &&
        event.target.matches(":focus-visible")
      ) {
        request(anchor(event.target), "keyboard");
        if (source && focusFrame === null)
          focusFrame = target.requestAnimationFrame(() => {
            focusFrame = null;
          });
      }
    },
    { signal },
  );
  document.addEventListener(
    "focusout",
    (event) => {
      if (
        nativeScrollOrigin &&
        (event.relatedTarget === content || event.target === content)
      )
        return;
      const next = anchor(event.relatedTarget);
      if (next !== suppressed) suppressed = null;
      if (next !== source) hide();
    },
    { signal },
  );
  document.addEventListener(
    "keydown",
    (event) => {
      const visible = shown();
      if (event.key === "Escape" && source) {
        suppressed = source;
        hide();
        if (!visible) return;
      } else if (
        visible &&
        document.activeElement === source &&
        content.scrollHeight > content.clientHeight &&
        (event.key === "PageDown" || event.key === "PageUp")
      ) {
        content.scrollTop +=
          event.key === "PageDown"
            ? content.clientHeight
            : -content.clientHeight;
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    { signal, capture: true },
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      nativeScrollOrigin = null;
      deferredHover = null;
      touchTarget = null;
      coveredMousePress =
        passThrough &&
        event.pointerType === "mouse" &&
        containsPoint(content, event);
      if (coveredMousePress) {
        event.preventDefault();
        event.stopPropagation();
      } else if (
        (event.pointerType === "touch" &&
          tip.getAttribute(triggerAttribute) !== "touch") ||
        !(event.target instanceof Node && tip.contains(event.target))
      ) {
        const grip = anchor(event.target);
        if (grip?.dataset.tooltipPlacement === "side") suppressed = grip;
        hide();
      }
    },
    { signal, capture: true },
  );
  document.addEventListener(
    "pointerup",
    (event) => {
      nativeScrollOrigin = null;
      if (event.pointerType !== "mouse" || event.buttons) return;
      const next = deferredHover;
      deferredHover = null;
      if (next && next === anchor(event.target)) {
        warmUntil = 0;
        followMouse(event);
      }
    },
    { signal, capture: true },
  );
  // WebViews can synthesize a click from touch events without pointer
  // events. A cancelled gesture or a scroll must not open the hint.
  document.addEventListener(
    "touchstart",
    (event) => {
      if (!(event.target instanceof Node && tip.contains(event.target))) hide();
      const next = anchor(event.target);
      touchTarget = next?.hasAttribute("data-tooltip-tap") ? next : null;
    },
    { signal, capture: true, passive: true },
  );
  document.addEventListener(
    "touchcancel",
    () => {
      touchTarget = null;
    },
    { signal, capture: true },
  );
  document.addEventListener(
    "click",
    (event) => {
      const tapped = touchTarget;
      touchTarget = null;
      if (
        tip.getAttribute(triggerAttribute) === "touch" &&
        event.target instanceof Node &&
        tip.contains(event.target)
      ) {
        hide();
        return;
      }
      if (
        tapped &&
        tapped === anchor(event.target) &&
        tapped.hasAttribute("data-tooltip-tap")
      ) {
        suppressed = null;
        request(tapped, "touch");
      }
    },
    { signal, capture: true },
  );
  function guardMouseAction(event: MouseEvent) {
    if (!passThrough) return;
    const pointer = "pointerType" in event ? event.pointerType : undefined;
    // Some WebViews report a MouseEvent without pointerType.
    const mouse = pointer
      ? pointer === "mouse"
      : coveredMousePress &&
        (event.detail > 0 ||
          event.button > 0 ||
          (event.type === "contextmenu" && event.ctrlKey));
    if (!mouse || (!coveredMousePress && !containsPoint(content, event)))
      return;
    event.preventDefault();
    event.stopPropagation();
  }
  // A double-click follows both click events from the same press sequence.
  for (const action of [
    "click",
    "auxclick",
    "contextmenu",
    "dblclick",
  ] as const)
    document.addEventListener(action, guardMouseAction, {
      signal,
      capture: true,
    });
  document.addEventListener(
    "scroll",
    (event) => {
      touchTarget = null;
      const scroller = event.target;
      if (scroller instanceof Node && tip.contains(scroller)) return;
      // Tab can scroll an ancestor to reveal the focused control before paint.
      if (
        focusFrame !== null &&
        keyboard() &&
        source &&
        scroller instanceof Node &&
        scroller !== source &&
        scroller.contains(source)
      )
        show(source);
      else hide();
    },
    { signal, capture: true },
  );
  target.addEventListener("resize", hide, { signal });
  target.addEventListener("blur", hide, { signal });
  function repositionForViewport() {
    if (!shown() || viewportFrame !== null) return;
    viewportFrame = target.requestAnimationFrame(() => {
      viewportFrame = null;
      if (source && shown()) show(source);
    });
  }
  target.visualViewport?.addEventListener("resize", repositionForViewport, {
    signal,
  });
  target.visualViewport?.addEventListener("scroll", repositionForViewport, {
    signal,
  });
  return () => {
    lifetime.abort();
    hide();
    tip.remove();
  };
}
