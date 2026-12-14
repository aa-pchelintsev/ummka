import { type ReactNode, useSyncExternalStore } from "react";
import "./feedback-notice.css";

type VerticalSpan = { top: number; bottom: number };
const windowBars = ".entry-bar, .channels-bar";
const clearOf = `${windowBars}, .channels-pane-head, .context-panel-header, .panel-heading, .entry-card button, .entry-card input:not([type=hidden]), .entry-card select, .entry-card textarea, .entry-card a[href], .entry-card label, .channels-panes .draft-wrap, .channels-panes .own-post-editor, .channels-panes .draft-command-popup`;
const deferredAttribute = "data-feedback-obscured";
const actionDeferredAttribute = "data-feedback-action-deferred";

function watchFeedbackDeferral(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, {
    attributeFilter: [deferredAttribute],
  });
  return () => observer.disconnect();
}

export function useFeedbackDeferral() {
  return useSyncExternalStore(watchFeedbackDeferral, () =>
    document.documentElement.hasAttribute(deferredAttribute),
  );
}

function feedbackGaps(
  controls: Set<Element>,
  safeArea: VerticalSpan,
  viewportHeight: number,
) {
  const occupied: VerticalSpan[] = [];
  for (const control of controls) {
    const rect = control.getBoundingClientRect();
    let top = Math.max(0, rect.top);
    let bottom = Math.min(viewportHeight, rect.bottom);
    for (
      let ancestor = control.parentElement;
      ancestor && top < bottom;
      ancestor = ancestor.parentElement
    ) {
      const { overflowY } = getComputedStyle(ancestor);
      if (!["auto", "scroll", "overlay", "hidden", "clip"].includes(overflowY))
        continue;
      const edge = ancestor.getBoundingClientRect();
      top = Math.max(top, edge.top);
      bottom = Math.min(bottom, edge.bottom);
    }
    if (
      top < bottom &&
      top - 8 < safeArea.bottom &&
      bottom + 8 > safeArea.top
    ) {
      occupied.push({
        top: Math.max(safeArea.top, top - 8),
        bottom: Math.min(safeArea.bottom, bottom + 8),
      });
    }
  }
  occupied.sort((a, b) => b.bottom - a.bottom);

  const gaps: VerticalSpan[] = [];
  let bottom = safeArea.bottom;
  for (const span of occupied) {
    if (bottom > span.bottom) gaps.push({ top: span.bottom, bottom });
    bottom = Math.min(bottom, span.top);
  }
  gaps.push({ top: safeArea.top, bottom });
  return gaps;
}

const height = ({ top, bottom }: VerticalSpan) => bottom - top;
const layouts = new WeakMap<Document, ReturnType<typeof windowFeedback>>();

type BriefPlacement = (state: "waiting" | "visible" | "retired") => void;

function windowFeedback(document: Document) {
  const root = document.documentElement;
  const safeArea = document.createElement("span");
  safeArea.className = "feedback-safe-area";
  document.body.append(safeArea);
  const notices = new Set<HTMLElement>();
  const placements = new Map<HTMLElement, BriefPlacement>();
  const retired = new WeakSet<HTMLElement>();
  let controls = new Set<Element>();
  function update() {
    let action: HTMLElement | undefined;
    let error: HTMLElement | undefined;
    let latest: HTMLElement | undefined;
    for (const notice of notices) {
      if (notice.hasAttribute("data-actionable")) action = notice;
      else if (notice.dataset.shown !== "false" && !retired.has(notice)) {
        latest = notice;
        if (notice.hasAttribute("data-feedback-error")) error = notice;
      }
    }
    const brief = error ?? latest;
    root.toggleAttribute("data-feedback-coexisting", Boolean(action && brief));
    if (!action && !brief) {
      root.removeAttribute(deferredAttribute);
      root.removeAttribute(actionDeferredAttribute);
      return;
    }
    for (const notice of notices) {
      const hidden =
        notice !== action &&
        notice !== brief &&
        notice.dataset.shown !== "false";
      // Keep the latest result waiting while an error is still on screen.
      if (hidden && notice !== latest) retired.add(notice);
      if (notice.hasAttribute("data-feedback-covered") !== hidden) {
        if (hidden) notice.setAttribute("data-feedback-covered", "");
        else notice.removeAttribute("data-feedback-covered");
      }
    }
    const viewport = root.clientHeight;
    const safeBounds = safeArea.getBoundingClientRect();
    const bar = document.querySelector(windowBars)?.getBoundingClientRect();
    const barBottom = bar?.height ? bar.bottom : 0;
    root.style.setProperty("--feedback-bar-bottom", `${barBottom}px`);
    const target = Math.max(
      0,
      ...Array.from(
        action?.querySelectorAll("button") ?? [],
        (button) => button.offsetHeight,
      ),
    );
    const gaps = feedbackGaps(
      controls,
      { top: Math.max(safeBounds.top, barBottom), bottom: safeBounds.bottom },
      viewport,
    );
    const largest = gaps.reduce((a, b) => (height(b) > height(a) ? b : a));
    const actionDeferred = target > height(largest);
    root.toggleAttribute(actionDeferredAttribute, actionDeferred);
    const actionHeight =
      action && !actionDeferred
        ? Math.max(target, Math.min(action.scrollHeight, viewport * 0.45))
        : 0;
    // Measure each arrangement independently of the last rendered width.
    root.removeAttribute("data-paired-feedback");
    let briefHeight = brief?.getBoundingClientRect().height ?? 0;
    const paired = Boolean(
      actionHeight &&
        briefHeight &&
        height(largest) < Math.max(44, target) + briefHeight + 4,
    );
    if (paired && brief) {
      root.setAttribute("data-paired-feedback", "");
      briefHeight = brief.getBoundingClientRect().height;
    }
    const briefDeferred = briefHeight > height(largest);
    if (briefDeferred) root.removeAttribute("data-paired-feedback");
    const briefSpace =
      briefHeight && !briefDeferred ? briefHeight + (actionHeight ? 4 : 0) : 0;
    const wantedHeight =
      paired && !briefDeferred
        ? Math.max(actionHeight, briefHeight)
        : actionHeight + briefSpace;
    const gap = gaps.find((gap) => height(gap) >= wantedHeight) ?? largest;
    root.style.setProperty(
      "--feedback-brief-height",
      `${briefDeferred ? 0 : briefHeight}px`,
    );
    root.style.setProperty("--feedback-inset", `${viewport - gap.bottom}px`);
    root.style.setProperty("--feedback-top", `${gap.top}px`);
    root.toggleAttribute(deferredAttribute, briefDeferred);
    if (action && !actionDeferred) {
      root.style.setProperty("--feedback-action-target", `${target}px`);
      root.style.setProperty(
        "--actionable-feedback-brief-space",
        `${paired ? 0 : briefSpace}px`,
      );
      root.style.setProperty(
        "--actionable-feedback-offset",
        `${action.getBoundingClientRect().height + 4}px`,
      );
    } else {
      root.style.removeProperty("--feedback-action-target");
      root.style.removeProperty("--actionable-feedback-offset");
      root.style.removeProperty("--actionable-feedback-brief-space");
    }
    for (const [notice, report] of placements) {
      if (!notice.isConnected || retired.has(notice)) report("retired");
      else report(notice === brief && !briefDeferred ? "visible" : "waiting");
    }
  }
  const sizes = new ResizeObserver(update);
  function watchControls() {
    if (
      Array.from(notices).every(
        (notice) => notice.dataset.shown === "false" || retired.has(notice),
      )
    )
      return;
    const next = new Set(document.querySelectorAll(clearOf));
    for (const control of controls)
      if (!next.has(control)) sizes.unobserve(control);
    for (const control of next)
      if (!controls.has(control)) sizes.observe(control);
    controls = next;
    update();
  }
  const layout = new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "attributes" && change.attributeName !== "data-shown")
        continue;
      const element =
        change.target instanceof Element
          ? change.target
          : change.target.parentElement;
      const brief = element?.closest<HTMLElement>(
        ".workspace-feedback:not([data-actionable])",
      );
      if (brief && notices.has(brief) && brief.dataset.shown !== "false") {
        retired.delete(brief);
        notices.delete(brief);
        notices.add(brief);
      }
    }
    watchControls();
  });
  layout.observe(document.body, {
    childList: true,
    characterData: true,
    attributes: true,
    subtree: true,
  });
  sizes.observe(root);
  sizes.observe(safeArea);
  document.addEventListener("scroll", update, true);
  document.addEventListener("load", update, true);
  return (notice: HTMLElement, report?: BriefPlacement) => {
    notices.add(notice);
    if (report) placements.set(notice, report);
    sizes.observe(notice);
    watchControls();
    return () => {
      notices.delete(notice);
      placements.delete(notice);
      sizes.unobserve(notice);
      if (notices.size) {
        update();
        return;
      }
      layout.disconnect();
      sizes.disconnect();
      safeArea.remove();
      document.removeEventListener("scroll", update, true);
      document.removeEventListener("load", update, true);
      root.style.removeProperty("--actionable-feedback-offset");
      root.style.removeProperty("--feedback-action-target");
      root.style.removeProperty("--feedback-brief-height");
      root.style.removeProperty("--feedback-bar-bottom");
      root.style.removeProperty("--feedback-inset");
      root.style.removeProperty("--feedback-top");
      root.style.removeProperty("--actionable-feedback-brief-space");
      root.removeAttribute("data-paired-feedback");
      root.removeAttribute("data-feedback-coexisting");
      root.removeAttribute(deferredAttribute);
      root.removeAttribute(actionDeferredAttribute);
      layouts.delete(document);
    };
  };
}

export function placeFeedback(
  element: HTMLElement | null,
  report?: BriefPlacement,
) {
  if (!element) return;
  const document = element.ownerDocument;
  let place = layouts.get(document);
  if (!place) {
    place = windowFeedback(document);
    layouts.set(document, place);
  }
  return place(element, report);
}

export function FeedbackNotice({
  children,
  label,
  actions,
  shown,
  role,
  tone,
}: {
  children: ReactNode;
  label?: string;
  actions?: ReactNode;
  shown?: boolean;
  role?: "status" | "alert";
  tone?: "error" | "success" | "info";
}) {
  if (label)
    return (
      <aside
        ref={placeFeedback}
        className="workspace-feedback"
        aria-label={label}
        data-actionable
      >
        <p role={role ?? "status"}>{children}</p>
        <div className="workspace-feedback__actions">{actions}</div>
      </aside>
    );
  return (
    <span
      ref={placeFeedback}
      className="workspace-feedback"
      data-shown={shown}
      data-feedback-error={tone === "error" || undefined}
      aria-hidden={shown === false || undefined}
      role={role}
    >
      {children}
    </span>
  );
}
