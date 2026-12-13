import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import "../channels/workspace-dom.test-utils.ts";
import { WindowSelect } from "./WindowSelect.tsx";

const long =
  "A considerably longer category than normally fits into a narrow field";
const options = [
  { value: "first", label: long },
  { value: "locked", label: "Locked category", disabledReason: "No access" },
  { value: "third", label: "Team badges" },
] as const;

type Category = (typeof options)[number]["value"];

function Form({
  submit,
  onChange,
}: {
  submit: () => void;
  onChange: (selection: Category) => void;
}) {
  const [value, setValue] = useState<Category>("first");
  return (
    <form onSubmit={submit}>
      <WindowSelect
        label="Category"
        value={value}
        options={options}
        onChange={(selected) => {
          onChange(selected);
          setValue(selected);
        }}
      />
      <button type="submit">Save</button>
    </form>
  );
}

test("the focused listbox navigates, explains disabled choices, and commits only an enabled choice", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const submit = vi.fn();
  const onChange = vi.fn();
  render(<Form submit={submit} onChange={onChange} />);
  const trigger = screen.getByRole("button", { name: `Category ${long}` });
  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  const list = screen.getByRole("listbox", { name: "Category" });
  const current = () => list.getAttribute("aria-activedescendant");
  expect(trigger.getAttribute("aria-controls")).toBe(list.id);
  const initial = within(list).getByRole("option", { selected: true });
  const locked = within(list).getByRole("option", {
    name: "Locked category",
    description: "No access",
  });
  const third = within(list).getByRole("option", { name: "Team badges" });
  expect(current()).toBe(initial.id);
  fireEvent.keyDown(list, { key: "ArrowDown" });
  expect(current()).toBe(locked.id);
  expect(locked.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(list, { key: "Enter" });
  fireEvent.click(locked);
  expect(list.closest("dialog")?.open).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
  expect(initial.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(list, { key: "End" });
  expect(current()).toBe(third.id);
  fireEvent.keyDown(list, { key: "Home" });
  expect(current()).toBe(initial.id);
  fireEvent.keyDown(list, { key: "t" });
  fireEvent.keyDown(list, { key: "e" });
  expect(current()).toBe(third.id);
  fireEvent.keyDown(list, { key: " " });
  expect(screen.queryByRole("listbox", { name: "Category" })).toBeNull();
  expect(screen.getByRole("button", { name: "Category Team badges" })).toBe(
    document.activeElement,
  );
  expect(onChange).toHaveBeenCalledExactlyOnceWith("third");
  expect(submit).not.toHaveBeenCalled();
});

test("searchable options support keyboard filtering without changing other selects", () => {
  const change = vi.fn();
  render(
    <WindowSelect
      label="Zone"
      value="auto"
      options={[
        {
          value: "auto",
          label: "Automatic · Rome",
          detail: "Europe/Rome",
          suffix: "UTC+1",
        },
        {
          value: "Rome",
          label: "Rome",
          detail: "Europe/Rome",
          suffix: "UTC+1",
        },
        {
          value: "New_York",
          label: "New York",
          detail: "America/New_York",
          suffix: "UTC-5",
        },
      ]}
      search={{
        placeholder: "Search zones",
        empty: "Nothing found",
        back: "Back",
        currentLabel: "Automatic · Rome",
      }}
      onChange={change}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Zone Automatic · Rome" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const input = screen.getByRole("combobox", { name: "Search zones" });
  fireEvent.change(input, { target: { value: "UTC" } });
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  fireEvent.change(input, { target: { value: "Europe" } });
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  const manual = screen.getByRole("option", {
    name: "Rome",
    description: "Europe/Rome UTC+1",
  });
  expect(input.getAttribute("aria-activedescendant")).toBe(manual.id);
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(change).toHaveBeenCalledWith("Rome");
  expect(document.activeElement).toBe(trigger);
});
