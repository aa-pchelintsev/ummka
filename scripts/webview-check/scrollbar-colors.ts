import { applyPalette, resolvePalette } from "../../src/appearance/palette.ts";
import { isMobile } from "../../src/build-platform.ts";

export function checkScrollbarColors(host: HTMLElement) {
  if (!CSS.supports("scrollbar-color", "black transparent")) return;
  const sidebar = host.querySelector(".channels-sidebar > .channels-pane-body");
  const body = host.querySelector(".channels-conversation-body");
  if (!sidebar || !body) throw Error("Missing Channels scroll areas");
  const native = isMobile || matchMedia("(forced-colors: active)").matches;
  const read = (element: Element) => getComputedStyle(element).scrollbarColor;
  const sample = document.createElement("span");
  host.append(sample);
  const style = host.style.cssText;
  const appearance = host.dataset.appearance;
  try {
    for (const mode of ["light", "dark"] as const) {
      applyPalette(host, mode, resolvePalette(mode));
      for (const [area, foreground, background] of [
        [sidebar, "on-navigation", "navigation"],
        [body, "text", "canvas"],
      ] as const) {
        sample.style.scrollbarColor = native
          ? "auto"
          : `color-mix(in srgb, var(--${foreground}) 60%, var(--${background})) transparent`;
        if (
          read(area) !== read(sample) ||
          getComputedStyle(area).scrollbarWidth !== "auto"
        )
          throw Error(`Unexpected ${mode} scrollbar on ${background}`);
      }
    }
  } finally {
    sample.remove();
    host.style.cssText = style;
    if (appearance === undefined) delete host.dataset.appearance;
    else host.dataset.appearance = appearance;
  }
}
