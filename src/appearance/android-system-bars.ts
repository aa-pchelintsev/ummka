import { addPluginListener, invoke } from "@tauri-apps/api/core";
import {
  animateAndroidScreen,
  visibleAndroidPane,
} from "./android-screen-motion.ts";
import { contrast } from "./palette.ts";

export type AndroidNavigationInsets = {
  top: number;
  bottom: number;
  left: number;
  right: number;
};

export async function observeAndroidNavigationInsets(signal: AbortSignal) {
  let observed = false;
  const style = document.documentElement.style;
  function apply({ top, bottom, left, right }: AndroidNavigationInsets) {
    if (signal.aborted) return;
    style.setProperty("--android-navigation-top", `${top}px`);
    style.setProperty("--android-navigation-bottom", `${bottom}px`);
    style.setProperty("--android-navigation-left", `${left}px`);
    style.setProperty("--android-navigation-right", `${right}px`);
  }
  try {
    const listener = await addPluginListener<AndroidNavigationInsets>(
      "system-bars",
      "navigation-insets",
      (insets) => {
        observed = true;
        apply(insets);
      },
    );
    const stop = () => {
      void listener.unregister().catch((error: unknown) => {
        console.error(
          "Could not stop observing Android navigation insets",
          error,
        );
      });
    };
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    const initial = await invoke<AndroidNavigationInsets>(
      "plugin:system-bars|navigation_insets",
    );
    if (!observed) apply(initial);
  } catch (error) {
    if (!signal.aborted)
      console.error("Could not read Android navigation insets", error);
  }
}

let lastDark: boolean | undefined;
let visibleScreen: HTMLDialogElement | undefined;
let openerRoute: string | undefined;

function headerColor(screen: HTMLDialogElement) {
  const box = getComputedStyle(screen);
  const header = screen.querySelector("header");
  const contentTop =
    screen.getBoundingClientRect().top + Number.parseFloat(box.paddingTop);
  // Search and other screens with inset content expose their own background.
  if (
    header &&
    Math.abs(header.getBoundingClientRect().top - contentTop) <= 1
  ) {
    const color = getComputedStyle(header).backgroundColor;
    if (color !== "rgba(0, 0, 0, 0)") return color;
  }
  return box.backgroundColor;
}

export function syncAndroidSystemBars() {
  const screen = Array.from(
    document.querySelectorAll<HTMLDialogElement>(
      'dialog[open][data-platform="android"][data-presentation="screen"]',
    ),
  ).at(-1);
  const drawer = document.querySelector<HTMLElement>(
    '.search-drawer-layer[data-layout="screen"]:not([hidden])',
  );
  const color = screen
    ? headerColor(screen)
    : drawer && getComputedStyle(drawer).backgroundColor;
  let dark = false;
  if (color) {
    screen?.style.setProperty("--status-bar-surface", color);
    // Computed backgrounds of the opaque app palette serialize as rgb(r, g, b).
    const hex =
      "#" +
      color
        .match(/\d+/g)
        ?.slice(0, 3)
        .map((part) => Number(part).toString(16).padStart(2, "0"))
        .join("");
    dark = contrast(hex, "#000000") > contrast(hex, "#ffffff");
  }

  if (screen !== visibleScreen) {
    // A dialog can close to open an addressed destination after an async read.
    const returning =
      visibleScreen &&
      !visibleScreen.open &&
      visibleScreen.returnValue !== "navigate";
    const pane = document.querySelector<HTMLElement>(".channels-panes");
    const route = pane?.dataset.androidRoute;
    const returnedToOpener =
      returning && route !== undefined && route === openerRoute;
    visibleScreen = screen;
    openerRoute = screen ? route : undefined;
    if (screen) {
      // The status bar stays still. Full-screen controls and selectable text
      // retain their hit coordinates throughout the transition.
      for (const child of screen.children) {
        if (child instanceof HTMLElement) animateAndroidScreen(child, "switch");
      }
    } else if (!screen && returnedToOpener) {
      if (pane && (drawer || pane.clientWidth <= 740)) {
        const target =
          drawer?.querySelector<HTMLElement>(".search-results-pane") ??
          visibleAndroidPane(pane);
        if (target) animateAndroidScreen(target, "back");
      }
    }
  }
  if (dark === lastDark) return;
  lastDark = dark;
  void invoke("plugin:system-bars|set_dark_icons", { dark }).catch(
    (error: unknown) => {
      lastDark = undefined;
      console.error("Could not set Android status bar contrast", error);
    },
  );
}
