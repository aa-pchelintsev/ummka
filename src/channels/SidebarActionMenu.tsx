import {
  type ReactElement,
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { AnchoredMenuLabel } from "../controls/AnchoredMenuLabel.tsx";
import { observeAnchoredMenu } from "../controls/anchored-menu.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { prefersActionSheet, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { channelKindIconPaths } from "./channel-kind-icon-paths.ts";
import { sidebarCategoryCopy } from "./sidebar-category-copy.ts";

const optionsSelector =
  ":is([data-sidebar-menu-option], [data-favorite-action]):not(:disabled)";

const paths = {
  palette:
    "M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7 1.6 1.6 0 0 1 1-2.8h2.5a3.5 3.5 0 0 0 3.5-3.5 8 8 0 0 0-9-8Zm-5 8h.1m3-4h.1m5 0h.1m3 4h.1",
  eye: "M2 12s3.4-7 10-7 10 7 10 7-3.4 7-10 7-10-7-10-7Z M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
  sidebar: "M3 4h18v16H3z M9 4v16",
  send: "M10 14 21 3 M21 3l-6.5 18a.5.5 0 0 1-1 0L10 14 3 10.5a.5.5 0 0 1 0-1Z",
  keyboard: "M2 5h20v14H2z M5 9h1m2 0h1m2 0h1m2 0h1m2 0h1M6 14h12",
  desktop:
    "M3 5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z M7 20h10 M9 16v4 M15 16v4",

  ...channelKindIconPaths,
  info: "M3 12a9 9 0 1 0 18 0 9 9 0 0 0-18 0m9-4h.01M11 12h1v4h1",
  user: "M8 8a4 4 0 1 0 8 0a4 4 0 0 0 -8 0 M4 21a8 8 0 0 1 16 0",
  presence: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0 M8 12l3 3 5-6",
  bell: "M5 16h14l-2-4V9a5 5 0 0 0-10 0v3Zm5 3a2 2 0 0 0 4 0",
  bellOff:
    "M3 3l18 18M10 19a2 2 0 0 0 4 0M5 16h11M5 16l2-4V9c0-.57.1-1.11.27-1.62M10 4.42A5 5 0 0 1 17 9v3l.72 1.44",
  edit: "m4 16 11-11 4 4L8 20H4Zm9-9 4 4",
  alpha: "M3 16 6 6l3 10m-5-3h4m4-7h6l-6 10h6",
  recent: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 2",
  manual: "M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1",
  compass: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm4 5-2 6-6 2 2-6Z",
  plus: "M12 4v16M4 12h16",
  teams: "M3 21V10l5-4 5 4v11H3Zm8-13V3h10v18h-8m3-14h2m-2 4h2m-2 4h2",
  folder: "M3 19h18V7h-9l-2-2H3z",
  create: "M3 19h18V7h-9l-2-2H3zM12 10v6m-3-3h6",
  up: "M12 19V5m-6 6 6-6 6 6",
  down: "M12 5v14m-6-6 6 6 6-6",
  move: "M4 12h15m-6-6 6 6-6 6",
  back: "M19 12H5m7-7-7 7 7 7",
  close: "m6 6 12 12M18 6 6 18",
  logout: "M10 4H4v16h6m4-4 4-4-4-4m4 4H8",
  trash: "M3 6h18M8 6V3h8v3m3 0-1 15H6L5 6m5 4v7m4-7v7",
  chat: "M3 6h18v12H7l-4 3z",
  checks: "m2 12 4 4L17 5m-6 10 2 2L23 7",
  check: "m5 12 4 4L19 6",
  star: "M12 17.75 5.82 21l1.18-6.88-5-4.87 6.91-1L12 2l3.09 6.25 6.91 1-5 4.87L18.18 21z",
};

export function SidebarActionIcon({
  name,
  className,
}: {
  name: keyof typeof paths;
  className?: string;
}) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function SidebarActionMenu({
  id,
  title,
  subtitle,
  icon,
  mark,
  busy,
  compact,
  language,
  anchor,
  align,
  focus,
  dialogRef,
  dismiss,
  closeLabel,
  back,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  icon: keyof typeof paths;
  mark?: ReactNode;
  busy?: boolean;
  compact: boolean;
  language: EntryLanguage;
  align?: "left" | "right";
  anchor: () => HTMLButtonElement | null;
  focus?: string;
  dialogRef?: RefObject<HTMLDialogElement | null>;
  dismiss: () => void;
  closeLabel?: string;
  back?: () => void;
  children: ReactNode;
}) {
  const localDialog = useRef<HTMLDialogElement>(null);
  const dialog = dialogRef ?? localDialog;
  const lastFocused = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  function close() {
    if (busy) return;
    dialog.current?.close();
    dismiss();
    anchor()?.focus({ preventScroll: true });
  }
  function cancel() {
    if (busy) return;
    if (back) back();
    else close();
  }

  useLayoutEffect(() => {
    const box = dialog.current;
    if (!box) return;
    box.showModal();
    const target = focus
      ? box.querySelector<HTMLElement>(`[data-sidebar-menu-option="${focus}"]`)
      : null;
    (target ?? box.querySelector<HTMLButtonElement>(optionsSelector))?.focus({
      preventScroll: true,
    });
    return () => box.close();
  }, [dialog, focus]);
  useLayoutEffect(() => {
    const box = dialog.current;
    if (!box) return;
    return observeAnchoredMenu(
      box,
      () => {
        const element = anchor();
        if (!element) return;
        return {
          element,
          align:
            align ??
            (element.classList.contains("workspace-category__menu")
              ? "right"
              : "left"),
        };
      },
      { actionSheet: () => prefersActionSheet(compact) },
    );
  }, [align, anchor, dialog, compact]);
  useLayoutEffect(() => {
    const box = dialog.current;
    const previous = lastFocused.current;
    if (
      box?.open &&
      !busy &&
      previous &&
      (document.activeElement === document.body ||
        document.activeElement === box)
    ) {
      const target = box.contains(previous)
        ? previous
        : (backButton.current ?? closeButton.current);
      if (target && !target.matches(":disabled"))
        target.focus({ preventScroll: true });
    }
  });
  return (
    <WindowDialog
      presentation="actions"
      ref={dialog}
      id={id}
      aria-label={title}
      aria-busy={busy || undefined}
      onFocusCapture={(event) => {
        if (
          event.target instanceof HTMLElement &&
          event.target !== dialog.current
        )
          lastFocused.current = event.target;
      }}
      className="collection-channel-popover sidebar-favorite-menu sidebar-action-menu anchored-menu"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLButtonElement)
          guardButtonActivation(event);
        if (event.target instanceof HTMLInputElement || busy) return;
        if (event.key === "ArrowLeft" && back) {
          event.preventDefault();
          back();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
          return;
        const options = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            optionsSelector,
          ),
        );
        const at = options.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        const next =
          event.key === "Home" || (at < 0 && step > 0)
            ? 0
            : event.key === "End" || at < 0
              ? options.length - 1
              : (options.length + at + step) % options.length;
        options[next]?.focus();
        event.preventDefault();
      }}
      onBackdropDismiss={close}
    >
      <header className="anchored-menu__heading">
        {back ? (
          <button
            type="button"
            className="channels-icon-action"
            aria-label={sidebarCategoryCopy[language].back}
            disabled={busy}
            ref={backButton}
            onClick={back}
          >
            <SidebarActionIcon name="back" />
          </button>
        ) : (
          <span className="sidebar-action-menu__mark anchored-menu__mark">
            {mark ?? (
              <SidebarActionIcon
                name={icon}
                className={
                  icon === "folder" ? "collection-sheet-mark" : undefined
                }
              />
            )}
          </span>
        )}
        <div className="sidebar-action-menu__heading anchored-menu__title">
          <AnchoredMenuLabel text={title} />
          {subtitle && <AnchoredMenuLabel as="small" text={subtitle} />}
        </div>
        <button
          type="button"
          className="channels-icon-action"
          aria-label={closeLabel ?? sidebarCategoryCopy[language].close}
          disabled={busy}
          ref={closeButton}
          onClick={close}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
          >
            <path d="m6 6 12 12M6 18 18 6" />
          </svg>
        </button>
      </header>
      <div className="modal-scroll anchored-menu__actions">
        <fieldset
          className="collection-channel-actions"
          disabled={busy}
          inert={busy || undefined}
        >
          {children}
        </fieldset>
      </div>
    </WindowDialog>
  );
}

export function SidebarMenuItem({
  icon,
  label,
  detail,
  description,
  actionDescription,
  unavailable,
  current,
  tile,
  option,
  onClick,
  disabled,
  destructive,
}: {
  icon: keyof typeof paths | ReactElement;
  label: string;
  detail?: string;
  description?: string;
  actionDescription?: string;
  unavailable?: boolean;
  current?: boolean;
  tile?: boolean;
  option?: string;
  onClick: (keyboard: boolean) => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  const descriptionId = useId();
  return (
    <button
      type="button"
      className={tile ? "channel-favorite-tile" : "collection-channel-action"}
      data-destructive={destructive || undefined}
      data-sidebar-menu-option={option ?? ""}
      aria-label={
        description ? label : detail ? `${label} ${detail}` : undefined
      }
      aria-describedby={
        [
          description && descriptionId,
          actionDescription && `${descriptionId}-action`,
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
      aria-disabled={unavailable || undefined}
      aria-current={current || undefined}
      disabled={disabled}
      onClick={(event) => {
        if (!unavailable) onClick(event.detail === 0);
      }}
    >
      {typeof icon === "string" ? <SidebarActionIcon name={icon} /> : icon}
      <span>
        {label}
        {(description || detail) && (
          <small
            id={description ? descriptionId : undefined}
            className="sidebar-action-menu__detail"
          >
            {description ?? detail}
          </small>
        )}
      </span>
      {actionDescription && (
        <span hidden id={`${descriptionId}-action`}>
          {actionDescription}
        </span>
      )}
      {current && (
        <span className="sidebar-action-menu__current">
          <SidebarActionIcon name="check" />
        </span>
      )}
    </button>
  );
}
