import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import "../channels/workspace-dom.test-utils.ts";
import { WindowSelect } from "./WindowSelect.tsx";

afterEach(cleanup);

vi.mock("../build-platform.ts", () => ({ isMobile: true, isAndroid: true }));
vi.mock("../appearance/android-system-bars.ts", () => ({
  syncAndroidSystemBars: vi.fn(),
}));

test("an open phone search follows viewport changes and accepts an external keyboard", () => {
  vi.stubGlobal("innerWidth", 900);
  vi.stubGlobal("innerHeight", 800);
  const write = vi.fn();
  render(
    <WindowSelect
      label="Zone"
      value="old"
      options={[
        { value: "auto", label: "Automatic" },
        { value: "Rome", label: "Rome" },
      ]}
      search={{
        currentLabel: "Old",
        placeholder: "Search zones",
        empty: "Nothing found",
        back: "Back",
      }}
      onChange={write}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Zone Old" });
  fireEvent.click(trigger);
  const panel = screen.getByRole("dialog", { name: "Zone" });
  const input = screen.getByRole("combobox", { name: "Search zones" });
  expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
  expect(trigger.getAttribute("aria-controls")).toBe(panel.id);
  expect(input.getAttribute("aria-controls")).toBe(
    screen.getByRole("listbox").id,
  );
  expect(panel.getAttribute("data-presentation")).toBe("popover");
  fireEvent.keyDown(input, { key: "Enter", repeat: true });
  expect(write).not.toHaveBeenCalled();
  const announcement = screen.getByRole("status");
  expect(announcement.textContent).toBe("");
  fireEvent.change(input, { target: { value: "missing" } });
  expect(screen.getByText("Nothing found")).toBe(announcement);
  fireEvent.change(input, { target: { value: "Rom" } });
  vi.stubGlobal("innerHeight", 700);
  fireEvent(window, new Event("resize"));
  expect(panel.getAttribute("data-presentation")).toBe("screen");
  expect(panel.hasAttribute("data-covers-viewport")).toBe(true);
  expect(panel.style.height).toBe("700px");
  expect(document.activeElement).toBe(input);
  expect((input as HTMLInputElement).value).toBe("Rom");
  fireEvent.keyDown(input, { key: "Escape" });
  fireEvent.click(trigger);
  const list = screen.getByRole("listbox");
  expect(document.activeElement).toBe(list);
  fireEvent.keyDown(list, { key: "Tab" });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
  const back = screen.getByRole("button", { name: "Back" });
  expect(document.activeElement).toBe(back);
  fireEvent.keyDown(back, { key: "Tab" });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "Rom" } });
  fireEvent.keyDown(input, { key: "Tab" });
  expect(document.activeElement).toBe(back);
  vi.stubGlobal("innerHeight", 800);
  fireEvent(window, new Event("resize"));
  expect(panel.getAttribute("data-presentation")).toBe("popover");
  expect(panel.hasAttribute("data-covers-viewport")).toBe(false);
  expect(panel.style.height).toBe("");
  expect(document.activeElement).toBe(input);
  expect((input as HTMLInputElement).value).toBe("Rom");
  expect(write).not.toHaveBeenCalled();
});

test.each(["search", "command", "legacy command"])(
  "resizing a %s preserves manual scrolling and keeps a visible keyboard result in view",
  (mode) => {
    const search = mode === "search";
    const legacy = mode === "legacy command";
    vi.stubGlobal("innerWidth", legacy ? 390 : 900);
    vi.stubGlobal("innerHeight", 700);
    let resized!: () => void;
    const observe = vi.fn(),
      disconnect = vi.fn();
    if (legacy) vi.stubGlobal("ResizeObserver", undefined);
    vi.stubGlobal(
      legacy ? "MutationObserver" : "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe = observe;
        disconnect = disconnect;
      },
    );
    const write = vi.fn();
    render(
      <WindowSelect
        label="Zone"
        command={
          search
            ? undefined
            : {
                className: "stage",
                busy: false,
                revision: "1",
                onMount: () => undefined,
              }
        }
        value={search ? "Madrid" : null}
        options={[
          ...(search ? [{ value: "Madrid", label: "Madrid" }] : []),
          ...Array.from({ length: 14 }, (_, index) => ({
            value: String(index),
            label: `City ${index}`,
            detail: `America/${index}`,
          })),
        ]}
        search={
          search
            ? {
                currentLabel: "Madrid",
                placeholder: "Search zones",
                empty: "Nothing found",
                back: "Back",
              }
            : undefined
        }
        onChange={write}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Zone/ }));
    const list = screen.getByRole("listbox");
    if (legacy)
      expect(observe).toHaveBeenCalledWith(document.documentElement, {
        attributes: true,
        attributeFilter: ["style"],
      });
    else expect(observe).toHaveBeenCalledWith(list);
    const input = search ? screen.getByRole("combobox") : list;
    if (search) fireEvent.change(input, { target: { value: "america/" } });
    list.getBoundingClientRect = () => new DOMRect(0, 0, 320, 540);
    const first = screen.getByRole("option", { name: "City 0" });
    first.getBoundingClientRect = () =>
      new DOMRect(0, -list.scrollTop, 320, 44);
    list.scrollTop = 90;
    fireEvent.scroll(list);
    list.getBoundingClientRect = () => new DOMRect(0, 0, 320, 340);
    resized();
    expect(list.scrollTop).toBe(90);
    list.getBoundingClientRect = () => new DOMRect(0, 0, 320, 540);
    resized();
    expect(list.scrollTop).toBe(90);
    for (let i = 0; i < 10; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
    const row = screen.getByRole("option", { name: "City 10" });
    fireEvent(
      first,
      Object.assign(new Event("pointermove", { bubbles: true }), {
        pointerType: "mouse",
        clientX: 0,
        clientY: 0,
      }),
    );
    expect(input.getAttribute("aria-activedescendant")).toBe(row.id);
    vi.stubGlobal("innerHeight", 800);
    fireEvent(window, new Event("resize"));
    list.getBoundingClientRect = () => new DOMRect(0, 0, 320, 340);
    row.getBoundingClientRect = () =>
      new DOMRect(0, 440 - list.scrollTop, 320, 44);
    resized();
    expect(row.getBoundingClientRect().bottom).toBe(340);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(write).toHaveBeenCalledWith("10");
    expect(disconnect).toHaveBeenCalledOnce();
  },
);

test("a short Android sheet stays bottom anchored as native navigation changes its padding", () => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 700);
  try {
    render(
      <WindowSelect
        label="Stage"
        options={[{ value: "qa", label: "QA" }]}
        value="qa"
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stage QA" }));
    const panel = screen.getByRole("dialog");
    expect(panel.getAttribute("data-platform")).toBe("android");
    expect(panel.hasAttribute("data-sheet")).toBe(true);
    expect(panel.style.bottom).toBe("0px");
    expect(panel.style.top).toBe("auto");
    vi.stubGlobal("innerHeight", 250);
    fireEvent(window, new Event("resize"));
    expect(Number.parseFloat(panel.style.maxHeight)).toBeGreaterThanOrEqual(
      82 + 48 + 44,
    );
    vi.stubGlobal("innerWidth", 1000);
    vi.stubGlobal("innerHeight", 900);
    fireEvent(window, new Event("resize"));
    expect(panel.hasAttribute("data-sheet")).toBe(false);
    expect(panel.style.bottom).toBe("auto");
  } finally {
    vi.unstubAllGlobals();
  }
});
