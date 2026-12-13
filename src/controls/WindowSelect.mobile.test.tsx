import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import "../channels/workspace-dom.test-utils.ts";
import { WindowSelect } from "./WindowSelect.tsx";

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
