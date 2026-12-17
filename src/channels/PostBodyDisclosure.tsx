import {
  createContext,
  type ReactNode,
  useContext,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isAndroid } from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import {
  DisclosureMentionVisibility,
  useDisclosureMentions,
} from "./disclosure-mentions.tsx";
import {
  type DisclosurePosition,
  disclosureControls,
  restoreDisclosurePosition,
  TimelineLayoutScrollOwner,
  useDisclosureTransition,
} from "./reading-disclosure.ts";
import { measureTimeline, observeTimelineOffset } from "./timeline-viewport.ts";
import "./post-body-disclosure.css";

const copy = {
  en: { open: "Show full message", close: "Collapse message" },
  ru: { open: "Показать полностью", close: "Свернуть" },
};

function heightLimit() {
  return isAndroid ? Math.round(window.innerHeight / 2 + 54) : 720;
}

function readingAnchor(viewport: HTMLElement) {
  const pane = viewport.closest<HTMLElement>(".timeline-scroll");
  const post = viewport.closest<HTMLElement>("[data-post-id]");
  if (
    !pane ||
    !post ||
    post.getBoundingClientRect().bottom > pane.getBoundingClientRect().top
  )
    return null;
  const [visible] = measureTimeline(pane).anchors;
  const anchor =
    visible &&
    pane.querySelector<HTMLElement>(
      `[data-post-id="${CSS.escape(visible.id)}"]`,
    );
  return anchor
    ? { pane, anchor, top: anchor.getBoundingClientRect().top }
    : null;
}

const clippedControl = "data-post-disclosure-clipped";
const controls = `[${clippedControl}], ${disclosureControls}`;

function focusDisclosureAction(button: HTMLButtonElement | null | undefined) {
  if (!button || button.closest("[inert], [hidden]")) return;
  button.focus({ preventScroll: true });
  if (button.ownerDocument.activeElement === button) {
    button.scrollIntoView({ block: "nearest", inline: "nearest" });
    const pane = button.closest<HTMLElement>(".timeline-scroll");
    if (pane) observeTimelineOffset(pane);
  }
}

// A native dialog may scroll the timeline back to its original opener while
// closing. Capture the visible return control before the browser restores focus.
export function capturePostBodyFocus(control: HTMLElement) {
  const clipped = control.closest(
    `[${clippedControl}], [data-card-disclosure-clipped], [data-mention-clipped]`,
  );
  let target: HTMLElement | null = control;
  if (clipped) {
    target = null;
    let owner = control.closest("[data-published-disclosure]");
    while (owner && !target) {
      const action = owner.querySelector<HTMLButtonElement>(
        ":scope > [data-published-disclosure-action]",
      );
      if (action && !action.closest("[inert], [hidden]")) target = action;
      owner =
        owner.parentElement?.closest("[data-published-disclosure]") ?? null;
    }
  }
  const pane = target?.closest<HTMLElement>(".timeline-scroll");
  const rect = target?.getBoundingClientRect();
  const bounds = pane?.getBoundingClientRect();
  const place =
    target &&
    pane &&
    rect &&
    bounds &&
    rect.height > 0 &&
    rect.top >= Math.max(0, bounds.top) &&
    rect.bottom <= Math.min(window.innerHeight, bounds.bottom)
      ? { pane, anchor: target, top: rect.top }
      : undefined;
  return () => {
    if (!target?.isConnected || target.closest("[inert], [hidden]")) return;
    if (place) {
      target.focus({ preventScroll: true });
      restoreDisclosurePosition(place);
    } else if (clipped && target instanceof HTMLButtonElement) {
      focusDisclosureAction(target);
    } else {
      target.focus({ preventScroll: true });
    }
  };
}

function keepAuthoredInert(changes: MutationRecord[]) {
  for (const change of changes)
    if (
      change.attributeName === "inert" &&
      change.target instanceof HTMLElement
    )
      change.target.removeAttribute(clippedControl);
}

function restoreClippedControl(control: HTMLElement) {
  control.removeAttribute(clippedControl);
  control.removeAttribute("inert");
}

function updateClippedControls(text: HTMLDivElement, viewport: HTMLDivElement) {
  const targets = text.querySelectorAll<HTMLElement>(controls);
  if (!targets.length) return false;
  const bounds = viewport.getBoundingClientRect();
  if (!bounds.width) return false;
  const active = document.activeElement;
  let lostFocus = false;
  for (const control of targets) {
    const dialog = control.closest("dialog[open]");
    const rect = control.getBoundingClientRect();
    const hidden =
      !control.matches(":disabled") &&
      !(dialog && text.contains(dialog)) &&
      rect.height > 0 &&
      rect.top >= bounds.bottom;
    if (hidden && !control.hasAttribute("inert")) {
      lostFocus ||= control.contains(active);
      control.setAttribute(clippedControl, "");
      control.setAttribute("inert", "");
    } else if (!hidden && control.hasAttribute(clippedControl)) {
      restoreClippedControl(control);
    }
  }
  return lostFocus;
}

// An outgoing post can remount under a different day on confirmation.
export type OutgoingBody = { element: HTMLDivElement; expanded: boolean };
export const OutgoingBodies = createContext<Map<string, OutgoingBody> | null>(
  null,
);
export function PostBodyDisclosure({
  pendingId,
  outgoing,
  children,
  locale,
  maxHeight,
}: {
  pendingId?: string;
  outgoing?: boolean;
  children: ReactNode;
  locale: EntryLanguage;
  maxHeight?: number;
}) {
  const id = useId();
  const disclosure = useRef<HTMLDivElement>(null);
  const { permits, measure: measureMentions } = useDisclosureMentions();
  const viewport = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const contentChanges = useRef<MutationObserver | null>(null);
  const position = useRef<DisclosurePosition | null>(null);
  const owner = useContext(TimelineLayoutScrollOwner);
  const remembered = useContext(OutgoingBodies);
  const [choice, setExpanded] = useState<boolean>();
  const expanded = choice ?? false;
  const source = !outgoing && pendingId && remembered?.get(pendingId);
  if (source && source.expanded !== expanded) {
    // Preserve the published choice unless focus is moving from the outgoing
    // action or a link that the collapsed body could hide.
    const active = source.element.ownerDocument.activeElement;
    const focused = source.element.contains(active);
    if (
      source.expanded
        ? choice === undefined || focused
        : focused && active?.hasAttribute("data-published-disclosure-action")
    )
      setExpanded(source.expanded);
  }
  useLayoutEffect(() => {
    if (!outgoing || !pendingId || !remembered || !disclosure.current) return;
    remembered.set(pendingId, { element: disclosure.current, expanded });
    return () => {
      remembered.delete(pendingId);
    };
  }, [outgoing, pendingId, expanded, remembered]);
  const [measured, setMeasured] = useState(() => ({
    limit: Math.min(maxHeight ?? Infinity, heightLimit()),
    overflow: false,
  }));
  const lastMeasurement = useRef(measured);
  const folded = measured.overflow && !expanded;
  const clippingHeight = folded ? measured.limit : null;

  const reconcileClippedControls = useEffectEvent(() => {
    const observer = contentChanges.current;
    if (!observer || !body.current || !viewport.current) return;
    // Respect an inert attribute authored by a child, even if the child
    // sets it while the disclosure already has it clipped.
    keepAuthoredInert(observer.takeRecords());
    const lostFocus = updateClippedControls(body.current, viewport.current);
    observer.takeRecords();
    if (lostFocus) focusDisclosureAction(button.current);
  });

  const publishMentions = useEffectEvent(
    (text: HTMLDivElement, bounds: DOMRect) => {
      const { height, width, top } = bounds;
      if (!width && lastMeasurement.current.overflow) return;
      const limit = Math.min(maxHeight ?? Infinity, heightLimit());
      if (!width || height <= limit || expanded) measureMentions(text);
      else if (
        folded &&
        measured.limit === limit &&
        measureMentions(text, top + limit)
      )
        focusDisclosureAction(button.current);
    },
  );
  const publishSize = useEffectEvent((text: HTMLDivElement) => {
    const bounds = text.getBoundingClientRect();
    const { height, width } = bounds;
    const limit = Math.min(maxHeight ?? Infinity, heightLimit());
    publishMentions(text, bounds);
    if (!width) return;
    const overflow = height > limit;
    const previous = lastMeasurement.current;
    if (previous.overflow === overflow && previous.limit === limit) {
      reconcileClippedControls();
      return;
    }
    if (measured.overflow === overflow && measured.limit === limit) {
      // The pending disclosure change and its scroll correction were superseded.
      position.current = null;
      reconcileClippedControls();
    } else if (!owner && viewport.current) {
      position.current ??= readingAnchor(viewport.current);
    }
    // A second observation can arrive before React commits the first one.
    const next = { overflow, limit };
    lastMeasurement.current = next;
    setMeasured(next);
  });

  useLayoutEffect(() => {
    const text = body.current;
    if (!text) return;
    const measure = () => publishSize(text);
    measure();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : undefined;
    observer?.observe(text);
    if (isAndroid) window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      if (isAndroid) window.removeEventListener("resize", measure);
    };
  }, []);

  useLayoutEffect(() => {
    const text = body.current;
    if (!folded || !text) return;
    const mutations = new MutationObserver((changes) => {
      keepAuthoredInert(changes);
      reconcileClippedControls();
      publishMentions(text, text.getBoundingClientRect());
    });
    contentChanges.current = mutations;
    mutations.observe(text, {
      childList: true,
      characterData: true,
      subtree: true,
      attributeFilter: [
        "class",
        "disabled",
        "hidden",
        "inert",
        "open",
        "style",
        "tabindex",
      ],
    });
    return () => {
      keepAuthoredInert(mutations.takeRecords());
      mutations.disconnect();
      contentChanges.current = null;
      for (const control of text.querySelectorAll<HTMLElement>(
        `[${clippedControl}]`,
      ))
        restoreClippedControl(control);
    };
  }, [folded]);

  useLayoutEffect(() => {
    if (clippingHeight !== null) reconcileClippedControls();
  }, [clippingHeight]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new body or expansion can change which handles are readable at the same measured height.
  useLayoutEffect(() => {
    const text = body.current;
    if (text) publishMentions(text, text.getBoundingClientRect());
  }, [children, expanded, folded, measured.limit]);

  useLayoutEffect(() => {
    const place = position.current;
    position.current = null;
    if (place) restoreDisclosurePosition(place);
  });
  const transition = useDisclosureTransition(expanded, setExpanded, {
    viewport,
    content: body,
    clipped: clippedControl,
  });

  return (
    <div
      ref={disclosure}
      className="post-body-disclosure"
      data-published-disclosure=""
    >
      <div
        id={id}
        className="post-body-disclosure-viewport"
        ref={viewport}
        data-collapsed={!expanded || undefined}
        data-folded={folded || undefined}
        style={!expanded ? { maxBlockSize: measured.limit } : undefined}
      >
        <div className="post-body-disclosure-content" ref={body}>
          <DisclosureMentionVisibility value={permits}>
            {children}
          </DisclosureMentionVisibility>
        </div>
      </div>
      {measured.overflow && (
        <button
          type="button"
          className="post-body-disclosure-action reading-disclosure-action"
          ref={button}
          data-published-disclosure-action=""
          aria-controls={id}
          aria-expanded={expanded}
          {...transition}
        >
          {expanded ? copy[locale].close : copy[locale].open}
        </button>
      )}
    </div>
  );
}
