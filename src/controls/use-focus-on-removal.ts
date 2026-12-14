import { type RefObject, useCallback } from "react";

export function useFocusOnRemoval(target: RefObject<HTMLElement | null>) {
  return useCallback(
    (control: HTMLElement | null) => {
      if (control)
        return () => {
          if (control.contains(control.ownerDocument.activeElement))
            target.current?.focus({ preventScroll: true });
        };
    },
    [target],
  );
}

// The original control may be hidden or gone after the window changes layout.
export function returnWindowFocus(
  previous: Element | null,
  surface: Element | null,
) {
  if (previous instanceof HTMLElement && previous.isConnected) {
    previous.focus({ preventScroll: true });
    if (document.activeElement === previous) return;
  }
  const target =
    surface instanceof HTMLDialogElement
      ? surface
      : surface?.querySelector<HTMLElement>("[data-window-focus-target]");
  target?.focus({ preventScroll: true });
}
