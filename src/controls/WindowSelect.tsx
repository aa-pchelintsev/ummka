import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { isAndroid } from "../build-platform.ts";
import { guardButtonActivation } from "./button-activation";
import { prefersActionSheet, WindowDialog } from "./WindowDialog.tsx";
import "./window-select.css";

type Option<Value extends string> = {
  value: Value;
  label: string;
  disabledReason?: string;
  detail?: string;
  detailNote?: string;
  suffix?: string;
  mark?: ReactNode;
};

function normalize(text: string) {
  return text.replace(/_/g, " ").toLowerCase().trim();
}

function placePanel(
  panel: HTMLDialogElement,
  trigger: HTMLButtonElement,
  list: HTMLDivElement,
  sheet: boolean,
) {
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? window.innerWidth;
  const height = viewport?.height ?? window.innerHeight;
  const bottom = top + height;
  const search = panel.classList.contains("window-select--search");
  if (sheet) panel.setAttribute("data-sheet", "");
  else panel.removeAttribute("data-sheet");
  if (sheet && search && height <= 240) panel.setAttribute("data-short", "");
  else panel.removeAttribute("data-short");
  if (search) panel.style.height = sheet ? `${height}px` : "";

  if (sheet) {
    panel.style.width = `${width}px`;
    // Reserve room for the heading, navigation inset and at least one
    // touch target in landscape. The list still scrolls independently.
    const cap = Math.min(height - 8, Math.max(height / 2, 220));
    panel.style.maxHeight = `${search ? height : cap}px`;
    panel.style.left = `${left}px`;
    // Keep a short sheet anchored when native navigation insets change
    // without resizing the WebView.
    panel.style.top = "auto";
    panel.style.bottom = `${window.innerHeight - bottom}px`;
    return;
  }

  panel.style.bottom = "auto";
  const margin = 8;
  const gap = 4;
  const field = trigger.getBoundingClientRect();
  const panelWidth = Math.min(
    width - 2 * margin,
    Math.max(field.width, search ? 340 : 160),
  );
  panel.style.width = `${panelWidth}px`;
  const below = bottom - field.bottom - margin - gap;
  const above = field.top - top - margin - gap;
  const desiredHeight = search ? 400 : Math.min(268, list.scrollHeight + 10);
  const up = below < desiredHeight && above > below;
  panel.style.maxHeight = `${Math.max(0, Math.min(search ? 400 : 268, up ? above : below))}px`;
  panel.style.left = `${Math.max(left + margin, Math.min(search ? field.right - panelWidth : field.left, left + width - panelWidth - margin))}px`;
  panel.style.top = `${up ? field.top - gap - panel.offsetHeight : field.bottom + gap}px`;
}

// Prefer the whole row. When even the detail cannot fit, keep the
// complete handle visible and allow the trailing statuses to scroll.
function choiceRect(option: Element, available: number) {
  const full = option.getBoundingClientRect();
  if (full.height <= available) return full;
  const detail = option.querySelector("small");
  if (!detail) return full;
  const rect = detail.getBoundingClientRect();
  if (rect.height <= available) return rect;
  return detail.querySelector("[data-handle]")?.getBoundingClientRect() ?? rect;
}

function reveal(list: HTMLDivElement, option: Element | null | undefined) {
  if (!option) return;
  // The keyboard may also clip the list itself inside the search body.
  // Read the new row position after scrolling each inner container.
  const body = list.parentElement;
  const remote = list.hasAttribute("data-remote");
  const detail = remote && option.querySelector("small");
  if (detail && body) {
    // WebView text zoom can change the number and height of lines
    // without changing rem sizes or the visual viewport.
    const height = Math.ceil(detail.getBoundingClientRect().height);
    const panel = body.parentElement;
    if (height > body.clientHeight && panel?.hasAttribute("data-sheet"))
      panel.setAttribute("data-short", "");
    if (height > list.clientHeight) {
      const target =
        height > body.clientHeight
          ? (detail.querySelector("[data-handle]") ?? detail)
          : detail;
      list.style.setProperty(
        "--directory-detail-height",
        `${Math.ceil(target.getBoundingClientRect().height)}px`,
      );
    }
  }
  const containers = body instanceof HTMLDivElement ? [list, body] : [list];
  for (const container of containers) {
    const bounds = container.getBoundingClientRect();
    const row = remote
      ? choiceRect(option, bounds.height)
      : option.getBoundingClientRect();
    if (row.height > bounds.height || row.bottom > bounds.bottom)
      container.scrollTop += Math.ceil(row.bottom - bounds.bottom);
    else if (row.top < bounds.top)
      container.scrollTop += Math.floor(row.top - bounds.top);
  }
}

// An active descendant can outlive a wheel or touch scroll. Both the
// results and the outer body can clip the disambiguating handle.
function visibleChoice(
  list: HTMLDivElement,
  option: Element,
  scrolling: boolean,
) {
  const inner = list.getBoundingClientRect();
  const outer = list.parentElement?.getBoundingClientRect() ?? inner;
  const bottom = Math.min(inner.bottom, outer.bottom);
  const top = Math.max(inner.top, outer.top);
  // Fractional scroll positions can round to the nearest CSS pixel.
  const target = choiceRect(option, bottom - top);
  // Keep arrow navigation moving past an oversized address. It must
  // still be fully visible to submit via Enter.
  if (scrolling && target.height > Math.min(inner.height, outer.height))
    return target.top < bottom && target.bottom > top;
  return target.top >= top - 1 && target.bottom <= bottom + 1;
}

export function WindowSelect<Value extends string>({
  label,
  command,
  value,
  options,
  search,
  disabled = false,
  commitUnchanged = false,
  disabledReason,
  hint,
  describedBy,
  onChange,
}: {
  label: string;
  value: Value | null;
  command?: {
    focusId?: string;
    className: string;
    busy: boolean;
    revision: string;
    onOpenChange?: (open: boolean) => void;
    onMount: (control: HTMLButtonElement) => (() => void) | undefined;
  };
  options: readonly Option<Value>[];
  search?: {
    placeholder: string;
    empty: string;
    back: string;
    currentLabel: string;
    remote?: {
      query: (term: string) => void;
      more?: () => void;
      retry?: { label: string; run: () => void };
      status?: string;
    };
    onOpen?: () => void;
  };
  disabled?: boolean;
  commitUnchanged?: boolean;
  disabledReason?: string;
  hint?: string;
  describedBy?: string;
  onChange: (value: Value) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y: number } | null>(null);
  const followActive = useRef(true);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const typed = useRef({ text: "", time: 0 });
  const [showing, setShowing] = useState(false);
  const [sheet, setSheet] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<Value | null>(value);
  const selectedLabel =
    search?.currentLabel ??
    options.find((option) => option.value === value)?.label;
  const blocked =
    disabled ||
    Boolean(disabledReason) ||
    (selectedLabel === undefined &&
      !(command && value === null && options.length));
  const open = showing && !blocked;
  const dialogId = search ? `${id}-dialog` : undefined;
  const listId = `${id}-options`;
  const remote = search?.remote;
  const term = remote ? "" : normalize(query);
  const visible = term
    ? options.filter(
        (option) =>
          normalize([option.label, option.detail].join(" ")).includes(term) ||
          option.suffix?.toLowerCase() === term,
      )
    : options;
  const index = visible.findIndex((option) => option.value === active);
  const activeIndex = index < 0 && visible.length && !remote ? 0 : index;
  const descendant =
    open && activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined;
  const choices =
    command?.revision ??
    JSON.stringify(
      options.map(({ value, label, disabledReason }) => [
        value,
        label,
        disabledReason,
      ]),
    );
  const detail = disabledReason || hint;
  const description = [describedBy, detail && `${id}-reason`]
    .filter(Boolean)
    .join(" ");

  const previousChoices = useRef(choices);
  useLayoutEffect(() => {
    if (blocked || choices !== previousChoices.current) setShowing(false);
    previousChoices.current = choices;
  }, [blocked, choices]);
  useLayoutEffect(() => {
    const modal = panel.current;
    const control = trigger.current;
    const results = list.current;
    if (!open || !modal || !control || !results) return;
    const viewport = window.visualViewport;
    const revealActive = () => {
      if (followActive.current)
        reveal(results, results.querySelector("[data-active]"));
    };
    const place = () => {
      const compact = prefersActionSheet();
      if (!compact && document.activeElement === back.current)
        input.current?.focus({ preventScroll: true });
      setSheet(compact);
      placePanel(modal, control, results, compact);
      revealActive();
    };
    drag.current = null;
    const focus =
      input.current && !prefersActionSheet() ? input.current : results;
    focus.setAttribute("autofocus", "");
    control.focus({ preventScroll: true });
    followActive.current = true;
    modal.showModal();
    place();
    focus.focus({ preventScroll: true });
    // Switching between a screen and a popover can resize the list again after placement.
    const sizes =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(revealActive)
        : undefined;
    sizes?.observe(results);
    // Android writes navigation insets to the root style without resizing
    // the viewport. Older WebViews cannot observe the list size directly.
    const insets =
      isAndroid && !sizes ? new MutationObserver(revealActive) : undefined;
    insets?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      sizes?.disconnect();
      insets?.disconnect();
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      focus.removeAttribute("autofocus");
      modal.close();
      if (control.isConnected && !control.closest("dialog:not([open])"))
        control.focus({ preventScroll: true });
    };
  }, [open]);

  const onOpenChange = command?.onOpenChange;
  useLayoutEffect(() => {
    if (!open || !onOpenChange) return;
    onOpenChange(true);
    return () => onOpenChange(false);
  }, [open, onOpenChange]);
  const onMount = command?.onMount;
  useLayoutEffect(() => {
    if (trigger.current) return onMount?.(trigger.current);
  }, [onMount]);

  const noRemoteRows = Boolean(remote) && !visible.length;
  const searchable = Boolean(search);
  useLayoutEffect(() => {
    if (!open || !list.current || !searchable) return;
    if (noRemoteRows) {
      setActive(null);
      list.current.style.removeProperty("--directory-detail-height");
    }
    followActive.current = true;
    if (query) list.current.scrollTop = 0;
    reveal(list.current, list.current.querySelector("[data-active]"));
  }, [open, query, searchable, noRemoteRows]);

  function show() {
    if (blocked || open) return;
    typed.current = { text: "", time: 0 };
    search?.onOpen?.();
    setSheet(prefersActionSheet());
    setQuery("");
    setActive(remote ? null : value);
    setShowing(true);
  }
  function close() {
    setShowing(false);
  }
  function highlight(index: number, scroll: boolean) {
    const option = visible[index];
    if (!option) return;
    followActive.current = true;
    setActive(option.value);
    if (scroll && index === visible.length - 1) remote?.more?.();
    if (scroll && list.current)
      reveal(list.current, list.current.children[index]);
  }
  function choose(index: number) {
    const option = visible[index];
    if (!open || !option || option.disabledReason) return;
    if (option.value !== value || commitUnchanged) onChange(option.value);
    close();
  }
  function clearHiddenChoice(scrolling = false) {
    const results = list.current;
    if (!remote || !results || activeIndex < 0) return false;
    const row = results.children[activeIndex];
    if (row && visibleChoice(results, row, scrolling)) return false;
    setActive(null);
    return true;
  }
  function move(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      return;
    if (
      event.target === input.current &&
      !["Tab", "ArrowUp", "ArrowDown", "Enter"].includes(event.key)
    )
      return;
    if (event.key === "Tab" && ((search && sheet) || remote?.retry)) return;
    if (event.key === "Enter" || event.target !== input.current) {
      guardButtonActivation(event);
      if (event.defaultPrevented) {
        event.stopPropagation();
        return;
      }
    }
    switch (event.key) {
      case "Tab":
        close();
        break;
      case "Enter":
      case " ":
        // The key event may arrive before the browser delivers scroll.
        if (!clearHiddenChoice()) choose(activeIndex);
        break;
      case "Home":
        highlight(0, true);
        break;
      case "End":
        highlight(visible.length - 1, true);
        break;
      case "ArrowDown":
        highlight(Math.min(activeIndex + 1, visible.length - 1), true);
        break;
      case "ArrowUp":
        highlight(Math.max(activeIndex - 1, 0), true);
        break;
      default: {
        if (
          event.key.length !== 1 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return;
        const now = performance.now();
        const prefix =
          (now - typed.current.time < 700 ? typed.current.text : "") +
          event.key.toLocaleLowerCase();
        typed.current = { text: prefix, time: now };
        const index = visible.findIndex((option) =>
          option.label.toLocaleLowerCase().startsWith(prefix),
        );
        if (index !== -1) highlight(index, true);
      }
    }
    event.preventDefault();
    event.stopPropagation();
  }

  const control = (
    <button
      className={
        command
          ? `window-select__trigger ${command.className}`
          : "window-select__trigger"
      }
      type="button"
      ref={trigger}
      tabIndex={0}
      aria-labelledby={command ? undefined : `${id}-label ${id}-value`}
      data-command-focus={command?.focusId}
      aria-busy={command?.busy || undefined}
      data-tooltip={command ? undefined : selectedLabel}
      data-tooltip-overflow={command ? undefined : ".window-select__value"}
      aria-haspopup={search ? "dialog" : "listbox"}
      aria-expanded={open}
      aria-controls={command && !open ? undefined : (dialogId ?? listId)}
      aria-disabled={blocked || undefined}
      aria-describedby={description || undefined}
      onClick={(event) => {
        pointer.current = { x: event.clientX, y: event.clientY };
        show();
      }}
      onKeyDown={(event) => {
        guardButtonActivation(event);
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        pointer.current = null;
        show();
      }}
    >
      {command ? (
        <span className="window-select__command">
          {label}
          {selectedLabel && (
            <span>
              {label.endsWith(":") ? " " : ": "}
              {selectedLabel}
            </span>
          )}
        </span>
      ) : (
        <span className="window-select__value" id={`${id}-value`}>
          {selectedLabel}
        </span>
      )}
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="m4 6 4 4 4-4" />
      </svg>
    </button>
  );
  // Long timelines should only mount a dialog for the open command.
  if (command && !open) return control;
  const Body = search ? "div" : Fragment;
  return (
    <>
      {command ? (
        control
      ) : (
        <div className="window-select">
          <span className="window-select__label" id={`${id}-label`}>
            {label}
          </span>
          {control}
          {detail && (
            <p className="window-select__reason" id={`${id}-reason`}>
              {detail}
            </p>
          )}
        </div>
      )}
      {createPortal(
        <WindowDialog
          id={dialogId}
          presentation={search && sheet ? "screen" : "popover"}
          className={`window-select__panel modal-layout${search ? " window-select--search" : ""}`}
          aria-label={label}
          data-directory={remote ? "" : undefined}
          ref={panel}
          onScrollCapture={remote ? () => clearHiddenChoice(true) : undefined}
          onCancel={(event) => {
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
          onKeyDown={(event) => {
            if (event.key === "Tab" && search && sheet && !remote?.retry) {
              event.preventDefault();
              event.stopPropagation();
              const toBack =
                event.target === input.current ||
                (event.target === list.current && event.shiftKey);
              (toBack ? back.current : input.current)?.focus();
              return;
            }
            if (
              event.key !== "Escape" ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
        >
          {search && (
            <h3 className="window-select__heading">
              <button
                ref={back}
                onFocus={remote ? () => setActive(null) : undefined}
                type="button"
                aria-label={search.back}
                onClick={close}
                onKeyDown={(event) => guardButtonActivation(event)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M14 8H2m5-5L2 8l5 5" />
                </svg>
              </button>
              <span>{label}</span>
            </h3>
          )}
          <Body>
            {search ? (
              <>
                <label className="window-select__search">
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="7" cy="7" r="5" />
                    <path d="m11 11 4 4" />
                  </svg>
                  <input
                    ref={input}
                    role="combobox"
                    aria-label={search.placeholder}
                    placeholder={search.placeholder}
                    aria-autocomplete="list"
                    aria-expanded={open}
                    aria-controls={listId}
                    aria-activedescendant={descendant}
                    value={query}
                    onKeyDown={move}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      remote?.query(event.target.value);
                      setActive(remote ? null : value);
                    }}
                  />
                </label>
                <p
                  className="window-select__empty"
                  role="status"
                  aria-live="polite"
                >
                  {open &&
                    (remote?.status ?? (!visible.length && search.empty))}
                </p>
                {remote?.retry && (
                  <button
                    className="window-select__retry"
                    type="button"
                    onClick={() => {
                      input.current?.focus();
                      remote.retry?.run();
                    }}
                  >
                    {remote.retry.label}
                  </button>
                )}
              </>
            ) : (
              <h3
                className="window-select__heading"
                data-command={command ? "" : undefined}
                onPointerDown={(event) => {
                  if (!event.isPrimary || event.button !== 0) return;
                  drag.current = { id: event.pointerId, y: event.clientY };
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerUp={(event) => {
                  const start = drag.current;
                  if (start?.id !== event.pointerId) return;
                  drag.current = null;
                  if (event.clientY - start.y > 40) close();
                }}
                onPointerCancel={() => {
                  drag.current = null;
                }}
              >
                {label}
              </h3>
            )}
            <div
              className="window-select__list"
              role="listbox"
              data-remote={remote ? "" : undefined}
              id={listId}
              ref={list}
              onScroll={(event) => {
                const results = event.currentTarget;
                if (
                  results.scrollHeight -
                    results.scrollTop -
                    results.clientHeight <
                  80
                )
                  remote?.more?.();
                const row = results
                  .querySelector("[data-active]")
                  ?.getBoundingClientRect();
                if (!row) return;
                const bounds = results.getBoundingClientRect();
                followActive.current =
                  row.bottom > bounds.top && row.top < bounds.bottom;
              }}
              tabIndex={-1}
              aria-label={label}
              aria-activedescendant={descendant}
              onKeyDown={move}
            >
              {open &&
                visible.map((option, index) => {
                  const optionId = `${id}-option-${index}`;
                  const lines = (
                    <>
                      <span id={`${optionId}-label`}>{option.label}</span>
                      {option.suffix && (
                        <span
                          id={`${optionId}-suffix`}
                          className="window-select__suffix"
                        >
                          {option.suffix}
                        </span>
                      )}
                      {(option.disabledReason || option.detail) && (
                        <small id={`${optionId}-reason`}>
                          {option.detailNote && !option.disabledReason ? (
                            <>
                              <span data-handle="">{option.detail}</span>
                              {option.detailNote}
                            </>
                          ) : (
                            (option.disabledReason ?? option.detail)
                          )}
                        </small>
                      )}
                    </>
                  );
                  return (
                    // biome-ignore lint/a11y/useFocusableInteractive: The listbox owns focus and exposes this row with aria-activedescendant.
                    // biome-ignore lint/a11y/useKeyWithClickEvents: The listbox handles keyboard selection for its active row.
                    <div
                      key={option.value}
                      data-mark={option.mark ? "" : undefined}
                      className="window-select__option"
                      id={optionId}
                      role="option"
                      aria-labelledby={`${optionId}-label`}
                      aria-selected={option.value === value}
                      aria-disabled={
                        Boolean(option.disabledReason) || undefined
                      }
                      aria-describedby={
                        option.disabledReason || option.detail
                          ? `${optionId}-reason${option.suffix ? ` ${optionId}-suffix` : ""}`
                          : undefined
                      }
                      data-active={index === activeIndex ? "" : undefined}
                      onPointerMove={(event) => {
                        // WebKit can synthesize a stationary move after keyboard scrolling.
                        if (event.pointerType !== "mouse") return;
                        const { clientX: x, clientY: y } = event;
                        if (pointer.current?.x === x && pointer.current.y === y)
                          return;
                        pointer.current = { x, y };
                        highlight(index, false);
                      }}
                      onClick={() => choose(index)}
                    >
                      <svg viewBox="0 0 16 16" aria-hidden="true">
                        <path d="m3 8 3 3 7-7" />
                      </svg>
                      {option.mark ? (
                        <>
                          <span
                            className="window-select__mark"
                            aria-hidden="true"
                          >
                            {option.mark}
                          </span>
                          <span className="window-select__lines">{lines}</span>
                        </>
                      ) : (
                        lines
                      )}
                    </div>
                  );
                })}
            </div>
          </Body>
        </WindowDialog>,
        document.body,
      )}
    </>
  );
}
