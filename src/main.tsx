import { isTauri } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import {
  observeAndroidNavigationInsets,
  syncAndroidSystemBars,
} from "./appearance/android-system-bars";
import { observeKeyboardNavigation } from "./appearance/keyboard-navigation";
import { windowAppearance } from "./appearance/window";
import { isAndroid, isDesktop } from "./build-platform";
import { copyPublishedMentions } from "./channels/published-mention-copy";
import { observeTextTooltips } from "./controls/text-tooltip";
import { startZoom } from "./desktop/zoom";
import { installAbortSignalMethods } from "./device/abort-signal";
import { entryLanguage } from "./entry/language";
import "./appearance/base.css";
import "./controls/text-tooltip.css";

installAbortSignalMethods();
const container = document.getElementById("root");
if (!container) throw new Error("React mount element is missing");

const language = entryLanguage(window.navigator.languages);
document.documentElement.lang = language;
const stopKeyboardNavigation = observeKeyboardNavigation(window);
const stopTooltips = observeTextTooltips(window);
const stopSystemBars = isAndroid
  ? windowAppearance.subscribe(syncAndroidSystemBars)
  : undefined;
const navigation = new AbortController();
document.addEventListener("copy", copyPublishedMentions);
import.meta.hot?.dispose(() => {
  navigation.abort();
  stopKeyboardNavigation();
  stopTooltips();
  stopSystemBars?.();
  document.removeEventListener("copy", copyPublishedMentions);
});

const root = createRoot(container);
function render() {
  if (!navigation.signal.aborted) root.render(<App language={language} />);
}
// Measure before the first menu can open, so it has its final position on the
// first frame. Further measurements follow Android's inset changes.
if (isAndroid && isTauri()) {
  void observeAndroidNavigationInsets(navigation.signal).then(render);
} else if (isDesktop && isTauri()) {
  void startZoom(navigation.signal).then(render);
} else {
  render();
}
