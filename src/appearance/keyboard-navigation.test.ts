import { expect, test, vi } from "vitest";
import { observeKeyboardNavigation } from "./keyboard-navigation";

test("only trusted Tab and pointer input change keyboard focus presentation", () => {
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  const stop = observeKeyboardNavigation(window);
  const keydown = add.mock.calls.find(([type]) => type === "keydown")?.[1];
  const pointerdown = add.mock.calls.find(
    ([type]) => type === "pointerdown",
  )?.[1];
  const active = () =>
    document.documentElement.hasAttribute("data-keyboard-navigation");

  try {
    if (typeof keydown !== "function" || typeof pointerdown !== "function")
      throw Error("Missing window input listeners");
    const key = (options: Partial<KeyboardEvent>) =>
      keydown({ key: "Tab", isTrusted: true, ...options } as KeyboardEvent);
    const press = (isTrusted: boolean) =>
      pointerdown({ isTrusted } as PointerEvent);

    expect(active()).toBe(false);
    key({ isTrusted: false });
    key({ ctrlKey: true });
    key({ metaKey: true });
    key({ isComposing: true });
    key({ key: "a" });
    expect(active()).toBe(false);

    key({ shiftKey: true });
    expect(active()).toBe(true);
    press(false);
    key({ key: "a" });
    expect(active()).toBe(true);

    press(true);
    key({ key: "Enter" });
    expect(active()).toBe(false);
    key({});
    expect(active()).toBe(true);
  } finally {
    stop();
    expect(active()).toBe(false);
    expect(remove).toHaveBeenCalledWith("keydown", keydown, true);
    expect(remove).toHaveBeenCalledWith("pointerdown", pointerdown, true);
    add.mockRestore();
    remove.mockRestore();
  }
});

test("touch and mouse hide the keyboard ring without Pointer Events", () => {
  vi.stubGlobal("PointerEvent", undefined);
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  const stop = observeKeyboardNavigation(window);
  try {
    for (const type of ["touchstart", "mousedown"]) {
      const press = add.mock.calls.find(([name]) => name === type)?.[1];
      if (typeof press !== "function") throw Error(`Missing ${type}`);
      const root = document.documentElement;
      root.setAttribute("data-keyboard-navigation", "");
      press({ isTrusted: false } as Event);
      expect(root.hasAttribute("data-keyboard-navigation")).toBe(true);
      press({ isTrusted: true } as Event);
      expect(root.hasAttribute("data-keyboard-navigation")).toBe(false);
    }
  } finally {
    stop();
    for (const type of ["touchstart", "mousedown"])
      expect(remove).toHaveBeenCalledWith(type, expect.any(Function), true);
    add.mockRestore();
    remove.mockRestore();
    vi.unstubAllGlobals();
  }
});
