import { addPluginListener, invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import {
  type AndroidNavigationInsets,
  observeAndroidNavigationInsets,
  syncAndroidSystemBars,
} from "./android-system-bars.ts";

vi.mock("@tauri-apps/api/core", () => ({
  addPluginListener: vi.fn(),
  invoke: vi.fn(async () => {}),
}));

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("uses the visible Android header for icons, including theme changes and Back", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const screen = document.createElement("dialog");
  screen.open = true;
  screen.dataset.platform = "android";
  screen.dataset.presentation = "screen";
  screen.style.cssText = "background: white; padding: 0";
  const header = document.createElement("header");
  header.style.background = "rgb(242, 245, 248)";
  screen.append(header);
  document.body.append(screen);

  const sync = (dark: boolean) => {
    syncAndroidSystemBars();
    expect(invoke).toHaveBeenLastCalledWith(
      "plugin:system-bars|set_dark_icons",
      { dark },
    );
  };
  sync(true);
  expect(screen.style.getPropertyValue("--status-bar-surface")).toBe(
    "rgb(242, 245, 248)",
  );
  const sheet = document.createElement("dialog");
  sheet.open = true;
  sheet.dataset.platform = "android";
  sheet.dataset.presentation = "actions";
  document.body.append(sheet);
  sync(true);
  expect(invoke).toHaveBeenCalledTimes(1);

  header.style.background = "#18222f";
  sync(false);
  header.style.background = "transparent";
  sync(true);
  const drawer = document.createElement("div");
  drawer.className = "search-drawer-layer";
  drawer.dataset.layout = "screen";
  drawer.style.backgroundColor = "white";
  document.body.append(drawer);
  header.style.background = "#18222f";
  sync(false);
  screen.open = false;
  sync(true);
  drawer.style.backgroundColor = "#18222f";
  sync(false);
  drawer.style.backgroundColor = "white";
  sync(true);
  drawer.remove();
  sync(false);
});

function observeInsets() {
  let dispatch!: (insets: AndroidNavigationInsets) => void;
  const unregister = vi.fn(async () => {});
  vi.mocked(addPluginListener, { partial: true }).mockImplementation(
    async (_plugin, _event, report) => {
      dispatch = report;
      return { unregister };
    },
  );
  const controller = new AbortController();
  return {
    ready: observeAndroidNavigationInsets(controller.signal),
    dispatch: (insets: AndroidNavigationInsets) => dispatch(insets),
    stop() {
      controller.abort();
      for (const edge of ["top", "bottom", "left", "right"])
        document.documentElement.style.removeProperty(
          `--android-navigation-${edge}`,
        );
    },
    unregister,
  };
}

const navigationTop = () =>
  document.documentElement.style.getPropertyValue("--android-navigation-top");
const navigationBottom = () =>
  document.documentElement.style.getPropertyValue(
    "--android-navigation-bottom",
  );

it("updates the inset when Android switches navigation modes at the same window size", async () => {
  const native = vi.mocked(invoke);
  native.mockResolvedValueOnce({ top: 24, bottom: 24, left: 0, right: 0 });
  const observer = observeInsets();
  try {
    await observer.ready;
    expect(addPluginListener).toHaveBeenCalledExactlyOnceWith(
      "system-bars",
      "navigation-insets",
      expect.any(Function),
    );
    expect(native).toHaveBeenCalledExactlyOnceWith(
      "plugin:system-bars|navigation_insets",
    );
    expect(navigationTop()).toBe("24px");
    expect(navigationBottom()).toBe("24px");
    observer.dispatch({ top: 32, bottom: 48, left: 0, right: 0 });
    expect(navigationTop()).toBe("32px");
    expect(navigationBottom()).toBe("48px");
    expect(native).toHaveBeenCalledTimes(1);
  } finally {
    observer.stop();
  }
  expect(observer.unregister).toHaveBeenCalledOnce();
});

it("uses the next Android inset event when the initial measurement is unavailable", async () => {
  const failure = new Error("Window insets are not available");
  vi.mocked(invoke).mockRejectedValueOnce(failure);
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const observer = observeInsets();
  try {
    await observer.ready;
    expect(report).toHaveBeenCalledWith(
      "Could not read Android navigation insets",
      failure,
    );
    expect(navigationBottom()).toBe("");
    observer.dispatch({ top: 32, bottom: 48, left: 0, right: 0 });
    expect(navigationTop()).toBe("32px");
    expect(navigationBottom()).toBe("48px");
  } finally {
    observer.stop();
    report.mockRestore();
  }
});

it("keeps a native inset event that arrives before the initial response", async () => {
  const native = vi.mocked(invoke);
  native.mockImplementationOnce(async () => {
    observer.dispatch({ top: 32, bottom: 48, left: 0, right: 0 });
    return { top: 24, bottom: 24, left: 0, right: 0 };
  });
  const observer = observeInsets();
  try {
    await observer.ready;
    expect(navigationTop()).toBe("32px");
    expect(navigationBottom()).toBe("48px");
  } finally {
    observer.stop();
  }
});
