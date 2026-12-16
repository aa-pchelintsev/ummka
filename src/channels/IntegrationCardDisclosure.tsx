import {
  type ReactNode,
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
  disclosureControls,
  useDisclosureTransition,
} from "./reading-disclosure.ts";

const copy = {
  en: {
    open: "Show in full",
    close: "Collapse",
    openCard: "Show full card",
    closeCard: "Collapse card",
  },
  ru: {
    open: "Показать полностью",
    close: "Свернуть",
    openCard: "Показать карточку полностью",
    closeCard: "Свернуть карточку",
  },
};
const clipped = "data-card-disclosure-clipped";
const textFragment = "data-card-text-fragment";
const textTail = "data-card-text-tail";

// This leaf owns its text node. Measuring the visual line and splitting its
// inaccessible tail never changes a React-managed child.
export function CardBodyText({ children }: { children: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.textContent = children;
  }, [children]);
  return <span ref={ref} data-card-text-fragment="" />;
}

function wholeLines(content: HTMLElement, top: number, limit: number) {
  const range = document.createRange();
  range.selectNodeContents(content);
  let height = 0;
  for (const rect of range.getClientRects()) {
    const bottom = rect.bottom - top;
    if (rect.height > 0 && bottom <= limit) height = Math.max(height, bottom);
  }
  return height;
}

function truncatedFooter(label: HTMLElement) {
  if (label.scrollWidth > label.clientWidth) return true;
  // CSSOM rounds both widths to integers. Even a fraction of a pixel
  // can trigger text-overflow and hide part of a link under an ellipsis.
  const range = document.createRange();
  range.selectNodeContents(label);
  const inline = range.getBoundingClientRect();
  const bounds = label.getBoundingClientRect();
  return (
    inline.width > 0 &&
    (inline.right > bounds.right || inline.left < bounds.left)
  );
}

function ellipsisWidth(label: HTMLElement) {
  // The replacement glyph can be much narrower than an em (Roboto).
  // Keep the probe outside the observed subtree and the card's text.
  const font = getComputedStyle(label);
  const probe = document.createElement("span");
  probe.textContent = "…";
  probe.setAttribute("aria-hidden", "true");
  Object.assign(probe.style, {
    position: "fixed",
    visibility: "hidden",
    whiteSpace: "nowrap",
    fontFamily: font.fontFamily,
    fontSize: font.fontSize,
    fontWeight: font.fontWeight,
    fontStyle: font.fontStyle,
    letterSpacing: font.letterSpacing,
  });
  document.body.append(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width || parseFloat(font.fontSize);
}

function footerControlBounds(control: Element) {
  // Measure the last glyph, excluding a trailing separator or the right
  // border and padding of inline code at the edge of the ellipsis.
  if (/\s$/u.test(control.textContent ?? "") || control.querySelector("code")) {
    const nodes = document.createTreeWalker(
      control,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    );
    let tail: Text | HTMLImageElement | undefined;
    while (nodes.nextNode()) {
      const node = nodes.currentNode;
      if (
        node instanceof HTMLImageElement ||
        (node instanceof Text && /\S/u.test(node.data))
      )
        tail = node;
    }
    if (tail) {
      const content = document.createRange();
      content.selectNodeContents(control);
      if (tail instanceof Text)
        content.setEnd(tail, tail.data.replace(/[ \t\r\n]+$/u, "").length);
      else content.setEndAfter(tail);
      return content.getBoundingClientRect();
    }
  }
  return control.getBoundingClientRect();
}

function markClipped(node: Element) {
  if (node.hasAttribute("inert")) return;
  node.setAttribute(clipped, node.getAttribute("aria-hidden") ?? "");
  node.setAttribute("inert", "");
  node.setAttribute("aria-hidden", "true");
  // Android WebViews predating inert still need to skip clipped links.
  if ("inert" in node) return;
  const controls = Array.from(node.querySelectorAll(disclosureControls));
  if (node.matches(disclosureControls)) controls.push(node);
  for (const control of controls) {
    control.setAttribute(
      "data-disclosure-tab",
      control.getAttribute("tabindex") ?? "",
    );
    control.setAttribute("tabindex", "-1");
  }
}

function exposeContent(content: HTMLElement) {
  for (const tail of content.querySelectorAll(`[${textTail}]`)) {
    const first = tail.previousSibling;
    if (first instanceof Text) first.appendData(tail.textContent ?? "");
    tail.remove();
  }
  for (const node of content.querySelectorAll(`[${clipped}]`)) {
    const hidden = node.getAttribute(clipped);
    if (hidden) node.setAttribute("aria-hidden", hidden);
    else node.removeAttribute("aria-hidden");
    node.removeAttribute(clipped);
    node.removeAttribute("inert");
  }
  for (const node of content.querySelectorAll("[data-disclosure-tab]")) {
    const tab = node.getAttribute("data-disclosure-tab");
    if (tab !== null) {
      if (tab) node.setAttribute("tabindex", tab);
      else node.removeAttribute("tabindex");
      node.removeAttribute("data-disclosure-tab");
    }
  }
}

function clipContent(content: HTMLElement, cutoff: number) {
  const range = document.createRange();
  function split(node: Element) {
    const text = node.firstChild;
    if (!(text instanceof Text) || !text.length) return;
    range.selectNodeContents(text);
    const below = () =>
      Array.from(range.getClientRects()).some(
        (rect) => rect.height > 0 && rect.bottom > cutoff + 0.02,
      );
    if (!below()) return;
    let lower = 0;
    let upper = text.length;
    while (lower < upper) {
      const end = Math.ceil((lower + upper) / 2);
      range.setEnd(text, end);
      if (below()) upper = end - 1;
      else lower = end;
    }
    const tail = document.createElement("span");
    tail.setAttribute(textTail, "");
    tail.setAttribute("inert", "");
    tail.setAttribute("aria-hidden", "true");
    tail.append(text.splitText(lower));
    node.append(tail);
  }
  function clip(node: Element) {
    const rect = node.getBoundingClientRect();
    if (
      rect.height > 0 &&
      (rect.top >= cutoff ||
        (rect.bottom > cutoff && node.matches(disclosureControls)))
    ) {
      markClipped(node);
    } else if (node.hasAttribute(textFragment)) {
      split(node);
    } else {
      for (const child of node.children) clip(child);
    }
  }
  for (const child of content.children) clip(child);
}

export function IntegrationCardDisclosure({
  children,
  fields,
  heading,
  thumbnail,
  image,
  controls,
  footer,
  footerIcon,
  label,
  locale,
}: {
  children?: ReactNode;
  fields?: ReactNode;
  heading?: ReactNode;
  thumbnail?: ReactNode;
  image?: ReactNode;
  controls?: ReactNode;
  footer?: ReactNode;
  footerIcon?: ReactNode;
  label: string;
  locale: EntryLanguage;
}) {
  const id = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const focusAfterTrim = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const { permits, measure: measureMentions } = useDisclosureMentions();
  const [height, setHeight] = useState<number>();
  const [footerOverflows, setFooterOverflows] = useState(false);
  const folded = height !== undefined && !expanded;

  useLayoutEffect(() => {
    const content = children ? body.current : null;
    const footerNode = footer ? foot.current : null;
    if (!content && !footerNode) {
      setHeight(undefined);
      setFooterOverflows(false);
      return;
    }
    if (!content) setHeight(undefined);
    if (!footerNode) setFooterOverflows(false);
    const mutations = new MutationObserver(measure);
    function measure() {
      const bounds = content?.getBoundingClientRect();
      let limited: number | undefined;
      if (content && bounds?.width) {
        const limit = isAndroid
          ? Math.max(200, Math.round(window.innerHeight * 0.36))
          : 360;
        const active = document.activeElement;
        exposeContent(content);
        limited =
          bounds.height > limit
            ? wholeLines(content, bounds.top, limit)
            : undefined;
        if (limited !== undefined && !expanded) {
          clipContent(content, bounds.top + limited);
          // Ignore the line splits and inert markers applied by this measurement.
          mutations.takeRecords();
          mutations.observe(content, {
            subtree: true,
            childList: true,
            characterData: true,
            attributeFilter: ["class", "hidden", "style", "inert"],
          });
        } else mutations.disconnect();
        const clippedMention = measureMentions(
          content,
          !expanded && limited !== undefined ? bounds.top + limited : undefined,
        );
        if (clippedMention || active?.closest(`[${clipped}]`)) {
          if (button.current) button.current.focus({ preventScroll: true });
          else focusAfterTrim.current = true;
        }
        setHeight(limited);
      } else if (content) measureMentions(content);
      const footerOverflow = footerNode?.clientWidth
        ? expanded
          ? footerNode.scrollHeight >
            parseFloat(getComputedStyle(footerNode).lineHeight) + 1
          : truncatedFooter(footerNode)
        : undefined;
      if (footerNode) {
        const active = document.activeElement;
        exposeContent(footerNode);
        if (
          !expanded &&
          footerOverflow &&
          footerNode.querySelector(disclosureControls)
        ) {
          const bounds = footerNode.getBoundingClientRect();
          const edge = bounds.right - ellipsisWidth(footerNode);
          // Chromium includes the adjacent ellipsis in link and descendant
          // boxes. Measure without it, keeping formatting and inline media.
          footerNode.setAttribute("data-measuring-links", "");
          try {
            for (const control of footerNode.querySelectorAll(
              disclosureControls,
            )) {
              const rect = footerControlBounds(control);
              if (rect.left >= bounds.left && rect.right <= edge) continue;
              markClipped(control);
              if (control.contains(active)) {
                if (button.current)
                  button.current.focus({ preventScroll: true });
                else focusAfterTrim.current = true;
              }
            }
          } finally {
            footerNode.removeAttribute("data-measuring-links");
          }
        }
      }
      if (footerOverflow !== undefined) setFooterOverflows(footerOverflow);
      if (
        limited === undefined &&
        !footerOverflow &&
        (bounds?.width || footerNode?.clientWidth) &&
        button.current === document.activeElement
      ) {
        // The control is about to leave the DOM. Keep keyboard focus on the
        // nearest meaningful text instead of leaving the reading position.
        const card = button.current?.closest<HTMLElement>(
          "[data-published-card]",
        );
        const destination =
          card?.querySelector<HTMLElement>(
            ".published-integration-card-title",
          ) ?? card;
        if (destination) {
          destination.tabIndex = -1;
          destination.focus({ preventScroll: true });
        }
      }
    }
    measure();
    const observer = new ResizeObserver(measure);
    if (content) observer.observe(content);
    // Inline emoji can replace a long shortcode without resizing the label.
    // Attribute filters exclude inert and tabindex changes from measure().
    const footerChanges = footerNode && new MutationObserver(measure);
    if (footerNode) {
      observer.observe(footerNode);
      footerChanges?.observe(footerNode, {
        subtree: true,
        childList: true,
        characterData: true,
        attributeFilter: ["class", "style", "src", "hidden"],
      });
    }
    if (isAndroid && content) window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      footerChanges?.disconnect();
      mutations.disconnect();
      if (isAndroid && content) window.removeEventListener("resize", measure);
    };
  }, [children, footer, expanded, measureMentions]);

  useLayoutEffect(() => {
    if (
      (height !== undefined || footerOverflows) &&
      focusAfterTrim.current &&
      button.current
    ) {
      focusAfterTrim.current = false;
      button.current.focus({ preventScroll: true });
    }
  }, [height, footerOverflows]);

  const transition = useDisclosureTransition(expanded, setExpanded, {
    viewport,
    content: body,
    clipped,
  });

  const text = copy[locale];
  const content = children && (
    <div
      className="published-card-viewport"
      id={`${id}-body`}
      ref={viewport}
      data-published-card-part="body"
      data-folded={folded || undefined}
      style={folded ? { maxBlockSize: height } : undefined}
    >
      <div className="published-card-body" ref={body}>
        <DisclosureMentionVisibility value={permits}>
          {children}
        </DisclosureMentionVisibility>
      </div>
    </div>
  );
  return (
    <>
      {thumbnail ? (
        <div className="published-card-main-with-thumb">
          {heading}
          {thumbnail}
          {content}
        </div>
      ) : (
        <>
          {heading}
          {content}
        </>
      )}
      {(height !== undefined || footerOverflows) && (
        <button
          className="published-card-action reading-disclosure-action"
          type="button"
          ref={button}
          data-published-disclosure-action=""
          aria-label={`${expanded ? text.closeCard : text.openCard}: ${label}`}
          aria-expanded={expanded}
          aria-controls={[children && `${id}-body`, footer && `${id}-footer`]
            .filter(Boolean)
            .join(" ")}
          {...transition}
        >
          {expanded ? text.close : text.open}
        </button>
      )}
      {fields}
      {image}
      {controls}
      {(footer || footerIcon) && (
        <div
          className="published-card-footer"
          data-with-icon={footerIcon ? true : undefined}
          id={`${id}-footer`}
          ref={footerIcon ? undefined : foot}
          data-published-card-part="footer"
          data-expanded={expanded || undefined}
        >
          {footerIcon}
          {footerIcon && footer ? (
            <span ref={foot} className="published-card-footer-label">
              {footer}
            </span>
          ) : (
            footer
          )}
        </div>
      )}
    </>
  );
}
