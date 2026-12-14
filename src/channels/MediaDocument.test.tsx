import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { csvRows, MediaDocument } from "./MediaDocument.tsx";
import { MediaDownloads, MediaSave } from "./MediaViewer.tsx";

test("CSV preserves quoted newlines, delimiters, escaped quotes, empty cells and a BOM", () => {
  expect(csvRows('\uFEFFname,note,\r\n"one, two","a""b\nc",\r\n')).toEqual([
    ["name", "note", ""],
    ["one, two", 'a"b\nc', ""],
  ]);
  expect(() => csvRows('"open')).toThrow();
  expect(() => csvRows(",".repeat(12000))).toThrow();
});
test("recognizes semicolons and tabs outside quoted CSV fields", () => {
  expect(
    csvRows('\uFEFF"name, alias";note;amount\r\n"last; first";"a""b\nc";1,25'),
  ).toEqual([
    ["name, alias", "note", "amount"],
    ["last; first", 'a"b\nc', "1,25"],
  ]);
  expect(csvRows("name\tprice\nitem\t1,25")).toEqual([
    ["name", "price"],
    ["item", "1,25"],
  ]);
  expect(csvRows('name,value\n"one;two","x;y"')).toEqual([
    ["name", "value"],
    ["one;two", "x;y"],
  ]);
});
test("switches between table and original without fetching the document again", async () => {
  const read = vi.fn().mockResolvedValue('name;note\r\none;"a,b"');
  const props = {
    read,
    fileId: "file",
    postId: "post",
    language: "en" as const,
    format: "csv" as const,
    online: true,
  };
  const view = render(<MediaDocument {...props} raw={false} />);
  await screen.findByRole("cell", { name: "a,b" });
  expect(screen.getByRole("region", { name: "File contents" }).tabIndex).toBe(
    0,
  );
  view.rerender(<MediaDocument {...props} raw />);
  expect(view.container.querySelector("pre")?.textContent).toBe(
    'name;note\r\none;"a,b"',
  );
  expect(read).toHaveBeenCalledTimes(1);
});
test("a local draft keeps its document across connectivity changes", async () => {
  const read = vi.fn().mockResolvedValue("# Local");
  const props = {
    read,
    postId: null,
    fileId: "draft",
    workspace: 7,
    format: "md" as const,
    language: "en" as const,
    raw: false,
  };
  const view = render(<MediaDocument {...props} online={false} />);
  const heading = await screen.findByRole("heading", { name: "Local" });
  view.rerender(<MediaDocument {...props} online />);
  expect(screen.getByRole("heading", { name: "Local" })).toBe(heading);
  expect(read).toHaveBeenCalledTimes(1);
});

test("raw Markdown preserves the original and marks its syntax", async () => {
  const source = "# Notes\n\n- **Done**";
  const view = render(
    <MediaDocument
      read={async () => source}
      postId="p"
      fileId="f"
      format="md"
      raw
      online
      language="en"
    />,
  );
  await screen.findByText("# Notes");
  expect(view.container.querySelector("pre")?.textContent).toBe(source);
  expect(view.container.querySelector(".media-syntax")?.textContent).toBe(
    "# Notes",
  );
});
test("cancelling a native download leaves the action available", async () => {
  const save = vi.fn().mockRejectedValue("cancelled");
  render(<MediaSave name="chart.png" language="en" save={save} />);
  const button = screen.getByRole("button", { name: "Download chart.png" });
  fireEvent.click(button);
  await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("restoring download permission offers a new action after cancelling the old one", () => {
  const save = vi.fn((_signal: AbortSignal) => new Promise<void>(() => {}));
  const content = (allowed: boolean) => (
    <MediaDownloads value={allowed}>
      <MediaSave name="chart.png" language="en" save={save} />
    </MediaDownloads>
  );
  const view = render(content(true));
  const button = () => within(view.container).getByRole("button");
  fireEvent.click(button());
  view.rerender(content(false));
  expect(save.mock.calls[0]?.[0].aborted).toBe(true);
  view.rerender(content(true));
  expect(button().hasAttribute("disabled")).toBe(false);
});

test("front matter retains its original lines and highlights YAML only at the start", async () => {
  const yaml = "\uFEFF---\r\nservice:\r\n  enabled: true # active\r\n...\r\n";
  const source = yaml + "# Notes\n\n---\n\nBody";
  const props = {
    read: vi.fn().mockResolvedValue(source),
    postId: "p",
    fileId: "f",
    format: "md" as const,
    language: "en" as const,
    online: true,
  };
  const view = render(<MediaDocument {...props} raw={false} />);
  await within(view.container).findByRole("heading", { name: "Notes" });
  const block = view.container.querySelector(".media-front-matter");
  expect(block?.textContent).toBe(yaml);
  expect(block?.querySelector(".yaml-literal")?.textContent).toBe("true");
  expect(block?.querySelector(".yaml-comment")?.textContent).toBe("# active\r");
  expect(view.container.querySelectorAll("hr")).toHaveLength(1);
  view.rerender(<MediaDocument {...props} raw />);
  expect(view.container.querySelector("pre")?.textContent).toBe(source);
  expect(props.read).toHaveBeenCalledOnce();
});

test("Markdown attachments render the same highlighted fences inline", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  try {
    const source = 'const url = "<tag>";';
    const view = render(
      <MediaDocument
        read={async () => ["~~~js", source, "~~~"].join("\n")}
        postId="p"
        fileId="f"
        format="md"
        raw={false}
        online
        language="en"
      />,
    );
    await screen.findByText("const", { selector: ".syntax-keyword" });
    expect(view.container.querySelector("pre code")?.textContent).toBe(source);
    expect(view.container.querySelector("tag")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
