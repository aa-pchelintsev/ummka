import { hasPrimaryShortcutModifier } from "../build-platform";

export type ZoomAction = "zoom-in" | "zoom-out" | "zoom-reset";

export function zoomKey(event: KeyboardEvent): ZoomAction | undefined {
  if (
    event.isComposing ||
    event.defaultPrevented ||
    event.altKey ||
    !hasPrimaryShortcutModifier(event)
  )
    return;
  if (event.key === "=" || event.key === "+") return "zoom-in";
  if (event.key === "-" || event.key === "_") return "zoom-out";
  if (event.key === "0") return "zoom-reset";
}

// AppKit consumes the accelerator before the WebView receives a keydown.
export function onDocumentZoom(
  handle: (action: ZoomAction) => void,
  reader?: HTMLElement | null,
) {
  function receive(event: Event) {
    if (
      event.defaultPrevented ||
      (reader !== undefined && !reader?.closest("dialog[open]:not([inert])"))
    )
      return;
    event.preventDefault();
    handle((event as CustomEvent<ZoomAction>).detail);
  }
  document.addEventListener("ummka-zoom", receive);
  return () => document.removeEventListener("ummka-zoom", receive);
}
