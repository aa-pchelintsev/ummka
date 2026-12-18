import {
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
} from "react";
import { syncAndroidSystemBars } from "../appearance/android-system-bars.ts";
import { isAndroid, isMobile } from "../build-platform.ts";
import "./action-button.css";
import "./window-dialog.css";
import "./window-form.css";
import "./window-form-fields.css";

type Presentation = "task" | "actions" | "alert" | "screen" | "popover";
type DialogProps = ComponentProps<"dialog">;

function isDialogBackdrop(
  event: Pick<MouseEvent<HTMLDialogElement>, "target" | "currentTarget">,
  point: Pick<MouseEvent, "clientX" | "clientY">,
) {
  if (event.target !== event.currentTarget) return false;
  const { left, top, right, bottom } =
    event.currentTarget.getBoundingClientRect();
  return (
    point.clientX < left ||
    point.clientX > right ||
    point.clientY < top ||
    point.clientY > bottom
  );
}

export function prefersActionSheet(compact = window.innerWidth <= 740) {
  return (
    isMobile &&
    (compact ||
      (window.innerWidth > window.innerHeight && window.innerHeight <= 740))
  );
}

export function useDialogViewport(dialog: RefObject<HTMLDialogElement | null>) {
  useLayoutEffect(() => {
    const node = dialog.current;
    const viewport = window.visualViewport;
    if (!node || !viewport) return;
    const measure = () => {
      node.style.setProperty(
        "--window-dialog-viewport-height",
        `${viewport.height}px`,
      );
      node.style.setProperty(
        "--window-dialog-viewport-top",
        `${viewport.offsetTop}px`,
      );
    };
    measure();
    viewport.addEventListener("resize", measure);
    viewport.addEventListener("scroll", measure);
    return () => {
      viewport.removeEventListener("resize", measure);
      viewport.removeEventListener("scroll", measure);
    };
  }, [dialog]);
}

export function useModalDialog(
  dialog: RefObject<HTMLDialogElement | null>,
  initialFocus: RefObject<HTMLElement | null>,
  { preventScroll = false }: { preventScroll?: boolean } = {},
) {
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    initialFocus.current?.focus({ preventScroll });
    return () => node.close();
  }, [dialog, initialFocus, preventScroll]);
}

export function DialogCloseButton({
  className,
  label,
  iconSize = 16,
  disabled,
  onClick,
}: {
  className: string;
  label: string;
  iconSize?: 16 | 18;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={className}
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {iconSize === 18 ? (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 16 16"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          aria-hidden="true"
        >
          <path d="m3 3 10 10M13 3 3 13" />
        </svg>
      )}
    </button>
  );
}

export function WindowDialog({
  presentation,
  coversViewport = isMobile && presentation === "screen",
  className,
  onBackdropDismiss,
  onCancel,
  onClick,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  ...props
}: DialogProps & {
  presentation: Presentation;
  coversViewport?: boolean;
  onBackdropDismiss?: () => void;
}) {
  const backdropPress = useRef<{
    id: number | "mouse";
    released: boolean;
  } | null>(null);
  const lastTouch = useRef(-Infinity);
  const legacyInput = typeof window.PointerEvent !== "function";
  useLayoutEffect(() => {
    if (!isAndroid || presentation !== "screen" || props.inert) return;
    // The parent opens the native dialog in its layout effect. Sample after both
    // effects, and again after removal when Back reveals the previous surface.
    queueMicrotask(syncAndroidSystemBars);
    return () => queueMicrotask(syncAndroidSystemBars);
  }, [presentation, props.inert]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Keyboard users dismiss the dialog with Escape or its close controls.
    <dialog
      {...props}
      onCancel={(event) => {
        if (event.target === event.currentTarget) onCancel?.(event);
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        backdropPress.current =
          event.isPrimary &&
          event.button === 0 &&
          !event.defaultPrevented &&
          isDialogBackdrop(event, event)
            ? { id: event.pointerId, released: false }
            : null;
      }}
      onPointerUp={(event) => {
        onPointerUp?.(event);
        const press = backdropPress.current;
        // A compatibility click can report the touch's starting coordinates.
        if (press?.id === event.pointerId)
          press.released =
            !event.defaultPrevented && isDialogBackdrop(event, event);
      }}
      onPointerCancel={(event) => {
        backdropPress.current = null;
        onPointerCancel?.(event);
      }}
      onMouseDown={(event) => {
        props.onMouseDown?.(event);
        if (!legacyInput) return;
        // A compatibility mouse sequence must not turn a canceled tap into
        // a new press. When available the browser identifies real mice.
        const { sourceCapabilities } =
          event.nativeEvent as globalThis.MouseEvent & {
            sourceCapabilities?: { firesTouchEvents: boolean } | null;
          };
        if (
          sourceCapabilities?.firesTouchEvents ??
          event.timeStamp - lastTouch.current < 500
        )
          return;
        backdropPress.current =
          event.button === 0 &&
          !event.defaultPrevented &&
          isDialogBackdrop(event, event)
            ? { id: "mouse", released: false }
            : null;
      }}
      onMouseUp={(event) => {
        props.onMouseUp?.(event);
        const press = backdropPress.current;
        if (legacyInput && press?.id === "mouse")
          press.released =
            event.button === 0 &&
            !event.defaultPrevented &&
            isDialogBackdrop(event, event);
      }}
      // Older Android WebViews emit a touch sequence and a compatibility
      // click. Wait for the click so it cannot hit the underlying timeline.
      onTouchStart={(event) => {
        props.onTouchStart?.(event);
        if (!legacyInput) return;
        const point = event.touches[0];
        backdropPress.current =
          event.touches.length === 1 &&
          !event.defaultPrevented &&
          isDialogBackdrop(event, point)
            ? { id: point.identifier, released: false }
            : null;
      }}
      onTouchMove={(event) => {
        props.onTouchMove?.(event);
        if (legacyInput) backdropPress.current = null;
      }}
      onTouchCancel={(event) => {
        props.onTouchCancel?.(event);
        if (legacyInput) {
          lastTouch.current = event.timeStamp;
          backdropPress.current = null;
        }
      }}
      onTouchEnd={(event) => {
        props.onTouchEnd?.(event);
        if (!legacyInput) return;
        lastTouch.current = event.timeStamp;
        const press = backdropPress.current;
        const point = event.changedTouches[0];
        if (press)
          press.released =
            !event.defaultPrevented &&
            event.touches.length === 0 &&
            event.changedTouches.length === 1 &&
            point.identifier === press.id &&
            isDialogBackdrop(event, point);
      }}
      onClick={(event) => {
        onClick?.(event);
        lastTouch.current = -Infinity;
        const dialog = event.currentTarget;
        const dismiss =
          backdropPress.current?.released &&
          dialog.open &&
          !event.defaultPrevented &&
          event.detail > 0 &&
          event.target === dialog;
        backdropPress.current = null;
        if (!dismiss) return;
        event.stopPropagation();
        if (onBackdropDismiss) onBackdropDismiss();
        else if (
          dialog.dispatchEvent(new Event("cancel", { cancelable: true }))
        )
          dialog.close();
      }}
      onToggle={(event) => {
        props.onToggle?.(event);
        if (isAndroid && presentation === "screen") syncAndroidSystemBars();
      }}
      className={className ? `window-dialog ${className}` : "window-dialog"}
      data-covers-viewport={coversViewport || undefined}
      data-presentation={isMobile ? presentation : undefined}
      data-platform={isMobile ? (isAndroid ? "android" : "ios") : undefined}
    />
  );
}

export function PromptDialog({
  presentation = "task",
  heading,
  close,
  cancel,
  action,
  className,
  children,
  onKeyDown,
  ...props
}: DialogProps & {
  heading: ReactNode;
  presentation?: "task" | "alert";
  close?: ReactNode;
  cancel?: ReactNode;
  action?: ReactNode;
  onBackdropDismiss?: () => void;
}) {
  const toolbar = presentation === "task" && isMobile && !isAndroid;
  return (
    <WindowDialog
      {...props}
      presentation={presentation}
      className={className ? `modal-layout ${className}` : "modal-layout"}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.key === "Enter" && event.repeat) event.preventDefault();
      }}
    >
      <header
        className="window-dialog__heading"
        data-confirmation-toolbar={toolbar || undefined}
      >
        {toolbar ? cancel : null}
        {heading}
        {toolbar ? action : close}
      </header>
      {children}
      {!toolbar && (cancel || action) && (
        <footer className="window-dialog__actions">
          {cancel}
          {action}
        </footer>
      )}
    </WindowDialog>
  );
}
