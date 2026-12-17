import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { isAndroid } from "../build-platform.ts";
import { useWorkspaceBack } from "./use-workspace-back.ts";

let press: () => void;
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: async (listener: () => void) => {
    press = listener;
    return { unregister() {} };
  },
}));

afterEach(cleanup);

test.each(isAndroid ? ["Escape", "Android Back"] : ["Escape"])(
  "%s only reaches the top dialog or its own attachment",
  (key) => {
    const editor = document.createElement("dialog");
    const opener = editor.appendChild(document.createElement("button"));
    const other = document.createElement("dialog");
    const cancel = vi.fn((event: Event) => event.preventDefault());
    other.addEventListener("cancel", cancel);
    editor.open = other.open = true;
    document.body.append(editor, other);
    const close = vi.fn();
    const leave = vi.fn();
    const back = () => {
      if (key === "Escape") fireEvent.keyDown(window, { key });
      else press();
    };
    try {
      renderHook(() => useWorkspaceBack({ opener, close }, leave));
      back();
      expect(cancel).toHaveBeenCalledOnce();
      expect(close).not.toHaveBeenCalled();
      other.remove();
      opener.focus();
      back();
      expect(close).toHaveBeenCalledOnce();
      expect(leave).not.toHaveBeenCalled();
    } finally {
      other.remove();
      editor.remove();
    }
  },
);

test("Escape respects composition and events already handled in a field", () => {
  const close = vi.fn();
  renderHook(() => useWorkspaceBack(false, close));
  fireEvent.keyDown(window, { key: "Escape", isComposing: true });
  const handled = new KeyboardEvent("keydown", {
    key: "Escape",
    cancelable: true,
  });
  handled.preventDefault();
  fireEvent(window, handled);
  expect(close).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(false);
  expect(close).toHaveBeenCalledOnce();
});
