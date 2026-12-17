import { onBackButtonPress } from "@tauri-apps/api/app";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PostBodyDisclosure } from "./PostBodyDisclosure.tsx";
import { PublishedCodeReader } from "./PublishedCodeReader.tsx";
import { MarkdownMath } from "./PublishedFormula.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { PublishedPostCards } from "./PublishedPostCards.tsx";
import {
  PublishedReaderWindow,
  PublishedTableScreen,
  usePublishedReaderWindow,
} from "./PublishedReaderWindow.tsx";
import { quoteSelection } from "./quote-selection.ts";
import { searchPostRanges } from "./search-post-highlight.ts";
import { useWorkspaceBack } from "./use-workspace-back.ts";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));

const environment = vi.hoisted(() => ({
  android: true,
  report: undefined as ((allowed: boolean) => void) | undefined,
  read: vi.fn<() => Promise<boolean>>(),
  start: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("../build-platform.ts", () => ({
  get isAndroid() {
    return environment.android;
  },
  get isMobile() {
    return environment.android;
  },
}));
vi.mock("../device/clipboard-policy.ts", () => ({
  readClipboardAllowed: environment.read,
  observeClipboardAllowed(report: (allowed: boolean) => void) {
    environment.start();
    environment.report = report;
    report(false);
    return environment.stop;
  },
}));

const exact = "\t<div>雪 ☃  </div>  \n\n\nlast  \n\n";
const first = `\`\`\`html\n${exact}\`\`\``;
const second = "```sh\nother source\n```";
const write = vi.fn<(source: string) => Promise<void>>();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function Workspace({
  message,
  scope = "release",
}: {
  message: string;
  scope?: string;
}) {
  const reader = usePublishedReaderWindow(scope, "# Release");
  useWorkspaceBack(Boolean(reader.opening), null);
  return (
    <PublishedReaderWindow value={reader.value}>
      <PostBodyDisclosure locale="en">
        <PublishedPostBody
          message={message}
          locale="en"
          authorName="Ada"
          inThread
        />
      </PostBodyDisclosure>
      <PublishedTableScreen reader={reader} />
      <PublishedCodeReader reader={reader} />
    </PublishedReaderWindow>
  );
}

function policy(allowed: boolean) {
  const report = environment.report;
  if (!report) throw Error("No policy listener");
  act(() => report(allowed));
}

const code = () => screen.getByRole("dialog", { name: "Code" });
const action = () => within(code()).getByRole("button", { name: "Copy code" });

beforeEach(() => {
  environment.android = true;
  environment.report = undefined;
  environment.read.mockReset().mockResolvedValue(true);
  environment.start.mockClear();
  environment.stop.mockClear();
  write.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: write },
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    if (this.contains(document.activeElement))
      (document.activeElement as HTMLElement).blur();
    this.open = false;
  };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([
  ["one", 1, null],
  ["one\ntwo\nthree\nfour", 4, null],
  ["one\ntwo\nthree\nfour\nfive", 5, "+1 line"],
])("opens a real fenced code block of %d lines", (source, lines, remaining) => {
  const { container } = render(
    <Workspace message={`\`\`\`\n${source}\n\`\`\``} />,
  );
  const button = screen.getByRole("button", {
    name: `Open code: ${lines} ${lines === 1 ? "line" : "lines"}`,
  });
  expect(button.querySelector("code")?.textContent).toBe(
    source.split("\n").slice(0, 4).join("\n"),
  );
  expect(
    container.querySelector(".post-code-remaining")?.textContent ?? null,
  ).toBe(remaining);
  fireEvent.click(button);
  expect(code().querySelector("pre code")?.textContent).toBe(source);
});

test("removing the source block withdraws the open reader and its copy action", () => {
  const { rerender } = render(<Workspace message={first} />);
  fireEvent.click(screen.getByRole("button", { name: /Open code/ }));
  policy(true);
  expect(action()).toBeTruthy();
  rerender(<Workspace message="" />);
  expect(screen.queryByRole("dialog", { name: "Code" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();
});

test.each([
  ["js", "updated()"],
  ["ts", "original()"],
])(
  "editing a block in place retires its reader and pending copy (%s %s)",
  async (language, text) => {
    const block = (lang: string, value: string) =>
      ["```" + lang, value, "```"].join("\n");
    const original = block("js", "original()");
    const { rerender } = render(<Workspace message={original} />);
    const open = () =>
      fireEvent.click(screen.getByRole("button", { name: /Open code/ }));
    open();
    policy(true);
    rerender(<Workspace message={original + "\n\nAnother paragraph."} />);
    const permission = deferred<boolean>();
    environment.read.mockReturnValueOnce(permission.promise);
    fireEvent.click(action());
    rerender(<Workspace message={block(language, text)} />);
    expect(screen.queryByRole("dialog", { name: "Code" })).toBeNull();
    await act(async () => permission.resolve(true));
    expect(write).not.toHaveBeenCalled();
    open();
    expect(code().querySelector("pre code")?.textContent).toBe(text);
  },
);

test("Android keeps tabs, empty lines, Unicode and HTML and updates focus and policy", async () => {
  render(<Workspace message={`${first}\n\n${second}`} />);
  const long = screen.getByRole("button", { name: "Open code: 6 lines" });
  const short = screen.getByRole("button", { name: "Open code: 1 line" });
  expect(long.querySelector("code")?.textContent).toBe(
    exact.split("\n").slice(0, 4).join("\n"),
  );
  expect(long.querySelector(".post-code-remaining")?.textContent).toBe(
    "+2 lines",
  );
  expect(long.querySelector(".syntax-name")?.textContent).toBe("div");
  fireEvent.click(long);
  const dialog = code();
  const region = within(dialog).getByRole("region", {
    name: "Full code, 6 lines",
  });
  expect(document.activeElement).toBe(region);
  expect(within(dialog).getByText("Ada · thread in # Release")).toBeTruthy();
  expect(dialog.querySelector("code")?.textContent).toBe(exact);
  expect(dialog.querySelector(".syntax-name")?.textContent).toBe("div");
  expect(dialog.querySelector("code div")).toBeNull();
  expect(dialog.querySelector(".post-code-line-numbers")?.textContent).toBe(
    "1\n2\n3\n4\n5\n6",
  );
  expect(
    within(dialog).queryByRole("button", { name: "Copy code" }),
  ).toBeNull();
  expect(
    within(dialog).getByText("Copying code is disabled on this device."),
  ).toBeTruthy();
  const copyEvent = () =>
    new Event("copy", { bubbles: true, cancelable: true });
  expect(region.dispatchEvent(copyEvent())).toBe(false);

  policy(true);
  expect(
    within(dialog).queryByText("Copying code is disabled on this device."),
  ).toBeNull();
  expect(region.dispatchEvent(copyEvent())).toBe(true);
  const pending = deferred<void>();
  write.mockReturnValueOnce(pending.promise);
  const button = action();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(action().getAttribute("aria-disabled")).toBe("true");
  await waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith(exact));
  expect(within(dialog).getByRole("status").textContent).toBe("");
  await act(async () => pending.resolve(undefined));
  expect(within(dialog).getByRole("status").textContent).toBe("Code copied.");

  button.focus();
  window.getSelection()?.removeAllRanges();
  const range = document.createRange();
  const raw = dialog.querySelector("code");
  if (!raw) throw Error("Missing rendered source");
  range.selectNodeContents(raw);
  window.getSelection()?.addRange(range);
  expect(window.getSelection()?.toString()).toBe(exact);
  policy(false);
  expect(window.getSelection()?.toString()).toBe("");
  expect(document.activeElement).toBe(region);
  expect(region.dispatchEvent(copyEvent())).toBe(false);
  expect(
    within(dialog).queryByRole("button", { name: "Copy code" }),
  ).toBeNull();
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(document.activeElement).toBe(long));
  expect(environment.start).toHaveBeenCalledOnce();
  expect(environment.stop).toHaveBeenCalledOnce();

  fireEvent.click(short);
  expect(environment.start).toHaveBeenCalledTimes(2);
  policy(true);
  fireEvent.click(action());
  await waitFor(() => expect(write).toHaveBeenLastCalledWith("other source"));
  fireEvent.click(within(code()).getByRole("button", { name: "Back" }));
  await waitFor(() => expect(document.activeElement).toBe(short));
});

test("Android rechecks immediately before writing and abandons a detached or revoked request", async () => {
  render(<Workspace message={first} />);
  const open = screen.getByRole("button", { name: /Open code/ });
  fireEvent.click(open);
  policy(true);
  const checked = deferred<boolean>();
  environment.read.mockReturnValueOnce(checked.promise);
  fireEvent.click(action());
  expect(action().getAttribute("aria-disabled")).toBe("true");
  policy(false);
  await act(async () => checked.resolve(true));
  expect(write).not.toHaveBeenCalled();

  policy(true);
  environment.read.mockResolvedValueOnce(false);
  fireEvent.click(action());
  await within(code()).findByText("Copying code is disabled on this device.");
  expect(write).not.toHaveBeenCalled();
  expect(
    within(code()).queryByRole("button", { name: "Copy code" }),
  ).toBeNull();

  policy(true);
  const detached = deferred<boolean>();
  environment.read.mockReturnValueOnce(detached.promise);
  fireEvent.click(action());
  fireEvent.click(within(code()).getByRole("button", { name: "Back" }));
  await act(async () => detached.resolve(true));
  expect(write).not.toHaveBeenCalled();
});

test.each([true, false])(
  "a pending read cannot resume after a revoke and re-grant (batched: %s)",
  async (batched) => {
    render(<Workspace message={first} />);
    fireEvent.click(screen.getByRole("button", { name: /Open code/ }));
    policy(true);
    const held = deferred<boolean>();
    environment.read.mockReturnValueOnce(held.promise);
    const button = action();
    fireEvent.click(button);
    if (batched) {
      const report = environment.report;
      if (!report) throw Error("No clipboard observer");
      act(() => {
        report(false);
        report(true);
      });
    } else {
      policy(false);
      policy(true);
    }
    expect(action() === button).toBe(batched);
    await act(async () => held.resolve(true));
    expect(write).not.toHaveBeenCalled();
    expect(within(code()).getByRole("status").textContent).toBe(
      "Copying code is restricted.",
    );
    expect(action().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(action());
    await waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith(exact));
  },
);

test("an allowed notification without a denial keeps a pending read valid", async () => {
  render(<Workspace message={first} />);
  fireEvent.click(screen.getByRole("button", { name: /Open code/ }));
  policy(true);
  const held = deferred<boolean>();
  environment.read.mockReturnValueOnce(held.promise);
  fireEvent.click(action());
  policy(true);
  await act(async () => held.resolve(true));
  expect(write).toHaveBeenCalledExactlyOnceWith(exact);
});

test("a newer policy notification is not overwritten by an earlier denied copy check", async () => {
  render(<Workspace message={first} />);
  fireEvent.click(screen.getByRole("button", { name: /Open code/ }));
  policy(true);
  const read = deferred<boolean>();
  environment.read.mockReturnValueOnce(read.promise);
  fireEvent.click(action());
  policy(true);
  await act(async () => read.resolve(false));
  expect(write).not.toHaveBeenCalled();
  expect(action().isConnected).toBe(true);
  expect(within(code()).getByRole("status").textContent).toBe(
    "Copying code is restricted.",
  );
});

test("returns to the pressed code when the browser restores another previous focus on close", async () => {
  render(
    <>
      <button type="button">Timeline</button>
      <Workspace message={first} />
    </>,
  );
  const before = screen.getByRole("button", { name: "Timeline" });
  const trigger = screen.getByRole("button", { name: /Open code/ });
  before.focus();
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (
    this: HTMLDialogElement,
  ) {
    this.open = false;
    before.focus();
  });
  fireEvent.click(trigger);
  fireEvent(code(), new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  vi.restoreAllMocks();
});

test("keeps a visible folded action in place when native dialog close scrolls to the old opener", async () => {
  const { container } = render(
    <div className="timeline-scroll">
      <Workspace message={first} />
    </div>,
  );
  const pane = container.firstElementChild as HTMLElement;
  const trigger = screen.getByRole("button", { name: /Open code/ });
  const action = document.createElement("button");
  action.setAttribute("data-published-disclosure-action", "");
  trigger.closest("[data-published-disclosure]")?.append(action);
  fireEvent.click(trigger);
  trigger.setAttribute("data-post-disclosure-clipped", "");
  pane.scrollTop = 500;
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 320, 420),
  );
  vi.spyOn(action, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 850 - pane.scrollTop, 125, 44),
  );
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementationOnce(
    function (this: HTMLDialogElement) {
      (document.activeElement as HTMLElement)?.blur();
      this.open = false;
      pane.scrollTop += 220;
    },
  );
  fireEvent(code(), new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(document.activeElement).toBe(action));
  expect(pane.scrollTop).toBe(500);
});

test.each([
  { kind: "Code", message: first },
  { kind: "Table", message: "| Key | Value |\n| --- | --- |\n| one | two |" },
])(
  "restores the folded post action after rotation while reading $kind",
  async ({ kind, message }) => {
    vi.stubGlobal("innerHeight", 844);
    const bounds = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("post-body-disclosure-content"))
          return new DOMRect(0, 0, 320, 600);
        if (this.classList.contains("post-body-disclosure-viewport"))
          return new DOMRect(
            0,
            0,
            320,
            Number.parseFloat(this.style.maxBlockSize),
          );
        return new DOMRect(0, 300, 160, 44);
      });
    try {
      const { rerender } = render(<Workspace message={message} />);
      const open = screen.getByRole("button", { name: /^Open (code|table)/ });
      const reveal = screen.getByRole("button", { name: "Show full message" });
      reveal.scrollIntoView = vi.fn();
      expect(open.hasAttribute("inert")).toBe(false);
      fireEvent.click(open);
      const dialog = screen.getByRole("dialog", { name: kind });
      const rotate = (height: number) => {
        vi.stubGlobal("innerHeight", height);
        act(() => window.dispatchEvent(new Event("resize")));
      };
      rotate(390);
      expect(open.hasAttribute("inert")).toBe(true);
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
      await waitFor(() => expect(document.activeElement).toBe(reveal));
      expect(reveal.scrollIntoView).toHaveBeenCalledExactlyOnceWith({
        block: "nearest",
        inline: "nearest",
      });
      expect(reveal.getAttribute("aria-expanded")).toBe("false");

      rotate(844);
      fireEvent.click(open);
      rotate(390);
      rerender(<Workspace message={message} scope="another account" />);
      await act(async () => {});
      expect(screen.queryByRole("dialog", { name: kind })).toBeNull();
      expect(document.activeElement).toBe(document.body);
      expect(reveal.scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      bounds.mockRestore();
    }
  },
);

test("desktop keeps the entire block and copies only that source at 320px", async () => {
  environment.android = false;
  vi.stubGlobal("innerWidth", 320);
  render(<Workspace message={`${first}\n\n${second}`} />);
  expect(screen.queryByRole("button", { name: /Open code/ })).toBeNull();
  const [a, b] = screen.getAllByRole("button", { name: "Copy code" });
  write.mockRejectedValueOnce(
    new DOMException("Clipboard denied", "NotAllowedError"),
  );
  fireEvent.click(a);
  await waitFor(() =>
    expect(screen.getByText("Could not copy code.")).toBeTruthy(),
  );
  expect(write).toHaveBeenNthCalledWith(1, exact);
  fireEvent.click(b);
  await waitFor(() => expect(screen.getByText("Code copied.")).toBeTruthy());
  expect(write).toHaveBeenNthCalledWith(2, "other source");
  expect(environment.read).not.toHaveBeenCalled();
});

test("copy errors last four seconds and each successful copy starts a new two-second result", async () => {
  environment.android = false;
  vi.useFakeTimers();
  try {
    render(<Workspace message={first} />);
    const button = screen.getByRole("button", { name: "Copy code" });
    const status = screen.getByRole("status");
    button.focus();
    expect(fireEvent.pointerDown(button)).toBe(false);
    write.mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"));
    await act(async () => fireEvent.click(button));
    expect(status.textContent).toBe("Could not copy code.");
    expect(screen.getByText("Not copied")).toBeTruthy();
    act(() => vi.advanceTimersByTime(3999));
    expect(screen.getByText("Not copied")).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(status.textContent).toBe("");

    await act(async () => fireEvent.click(button));
    expect(status.textContent).toBe("Code copied.");
    const firstAnnouncement = status.firstElementChild;
    act(() => vi.advanceTimersByTime(1999));
    await act(async () => fireEvent.click(button));
    expect(status.firstElementChild).not.toBe(firstAnnouncement);
    act(() => vi.advanceTimersByTime(1999));
    expect(screen.getByText("Copied")).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText("Copied")).toBeNull();
    expect(status.textContent).toBe("");
    expect(document.activeElement).toBe(button);
    expect(write.mock.calls).toEqual([[exact], [exact], [exact]]);
  } finally {
    vi.useRealTimers();
  }
});

test("desktop colors explicit fences without changing search, inline code or source", () => {
  environment.android = false;
  const source = '// пример\nconst value: number = 42;\n\tlog("<img src=x>");';
  const message = (lang: string) =>
    ["`const value`", "", "~~~" + lang, source, "~~~"].join("\n");
  const { container, rerender } = render(
    <Workspace message={message("TS extra")} />,
  );
  const block = container.querySelector("pre code");
  expect(block?.className).toBe("language-TS");
  expect(block?.textContent).toBe(source);
  expect(block?.querySelector(".syntax-comment")?.textContent).toBe(
    "// пример",
  );
  expect(block?.querySelector(".syntax-keyword")?.textContent).toBe("const");
  expect(block?.querySelector(".syntax-value")?.textContent).toBe("42");
  expect(block?.querySelector(".syntax-string")?.textContent).toBe(
    '"<img src=x>"',
  );
  expect(container.querySelector("img, p code span")).toBeNull();
  const ranges = searchPostRanges(container, /const value: number = 42/g);
  expect(ranges.map(String)).toEqual(["const value: number = 42"]);
  for (const lang of [
    "",
    "unknown",
    "constructor",
    "__proto__",
    "text",
    "txt",
    "vtt",
  ]) {
    rerender(<Workspace message={message(lang)} />);
    expect(container.querySelector("pre code")?.textContent).toBe(source);
    expect(container.querySelector("pre span")).toBeNull();
  }
});

test.each([
  ["js", "const ready = true;", "const"],
  ["py", "def hello():", "def"],
  ["swift", "let count = 2", "let"],
  ["yml", "build: true", "build:"],
  ["postgres", "SELECT 42;", "SELECT"],
  ["udiff", "+new", "+new"],
  ["m", "function y = test(x)", "function"],
])("renders the %s fence in a thread", (lang, source, token) => {
  environment.android = false;
  const { container } = render(
    <Workspace message={["```" + lang, source, "```"].join("\n")} />,
  );
  expect(container.querySelector("code span")?.textContent).toBe(token);
});

test("Android clips the highlighted source at four lines inside a token", () => {
  const comment = "/* start\nline\n\nцвет";
  const source = comment + "\nend */\nconst count = 1;";
  const { container } = render(
    <Workspace message={["~~~js", source, "~~~"].join("\n")} />,
  );
  expect(container.querySelector(".syntax-comment")?.textContent).toBe(comment);
  expect(container.querySelector(".syntax-keyword")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Open code/ }));
  expect(code().querySelector(".syntax-comment")?.textContent).toBe(
    comment + "\nend */",
  );
  expect(code().querySelector(".syntax-keyword")?.textContent).toBe("const");
  expect(code().querySelector("pre code")?.textContent).toBe(source);
});

test("the highlighting budget never clips a long source or its copy", async () => {
  environment.android = false;
  const source = "const count = 42; //".padEnd(16 * 1024, "a");
  const message = (value: string) => ["~~~ts", value, "~~~"].join("\n");
  const { container, rerender } = render(
    <Workspace message={message(source)} />,
  );
  expect(container.querySelector(".syntax-value")?.textContent).toBe("42");
  const longer = source + "b";
  rerender(<Workspace message={message(longer)} />);
  expect(container.querySelector("pre code")?.textContent).toBe(longer);
  expect(container.querySelector("pre span")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
  await waitFor(() => expect(write).toHaveBeenCalledWith(longer));
});

test.each(["c", "C", "cpp", "C++"])(
  "Mattermost %s uses C++ colors and keeps the original label",
  (language) => {
    environment.android = false;
    const source = "template<class T> void run(T value);";
    const { container } = render(
      <Workspace message={["~~~" + language, source, "~~~"].join("\n")} />,
    );
    const code = container.querySelector("pre code");
    expect(code?.className).toBe(`language-${language}`);
    expect(code?.textContent).toBe(source);
    expect(
      Array.from(
        container.querySelectorAll("code .syntax-keyword"),
        (node) => node.textContent,
      ),
    ).toEqual(["template", "class", "void"]);
  },
);

test("uses the current server math flags and quotes TeX instead of KaTeX markup", async () => {
  environment.android = false;
  const message = "Area $a^2$.\n\n~~~LaTeX\na^2 + b^2\n~~~";
  const workspace = (value?: "inline" | "block") => (
    <MarkdownMath value={value}>
      <Workspace message={message} />
    </MarkdownMath>
  );
  const { container, rerender } = render(workspace());
  expect(container.querySelector(".katex")).toBeNull();
  expect(container.querySelector("pre code")?.textContent).toBe("a^2 + b^2");
  rerender(workspace("block"));
  expect(container.querySelectorAll(".katex")).toHaveLength(1);
  rerender(workspace("inline"));
  expect(container.querySelectorAll(".katex")).toHaveLength(2);
  const post = container.querySelector<HTMLElement>(".published-post");
  if (!post) throw Error("post missing");
  const range = document.createRange();
  range.selectNodeContents(post);
  expect(quoteSelection(range, post)).toBe(
    "> Area $a^2$.\n>\n> ```LaTeX\n> a^2 + b^2\n> ```\n\n",
  );
  expect(searchPostRanges(post, /b\^2/gu)).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Copy formula" }));
  await waitFor(() => expect(write).toHaveBeenCalledWith("a^2 + b^2"));
  rerender(workspace());
  expect(container.querySelector(".katex")).toBeNull();
});

test("mobile formula reader shares clipboard permissions and closes when math is disabled", async () => {
  const message = "~~~tex\n\\frac{a}{b}\n~~~";
  const workspace = (value?: "block") => (
    <MarkdownMath value={value}>
      <Workspace message={message} />
    </MarkdownMath>
  );
  const { rerender } = render(workspace("block"));
  fireEvent.click(screen.getByRole("button", { name: "Open formula" }));
  const dialog = screen.getByRole("dialog", { name: "Formula" });
  expect(dialog.querySelector("math")).not.toBeNull();
  expect(
    within(dialog).queryByRole("button", { name: "Copy formula" }),
  ).toBeNull();
  policy(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "Copy formula" }));
  await waitFor(() => expect(write).toHaveBeenCalledWith("\\frac{a}{b}"));
  rerender(workspace());
  expect(dialog.isConnected).toBe(false);
});

test("TeX errors keep the source and untrusted commands cannot load images or links", () => {
  environment.android = false;
  const message = String.raw`$\unknown{x}$ and $\includegraphics{https://example.test/a}$ and $\href{https://example.test}{a}$`;
  const { container } = render(
    <MarkdownMath value="inline">
      <Workspace message={message} />
    </MarkdownMath>,
  );
  expect(container.querySelectorAll(".post-formula")).toHaveLength(3);
  expect(container.querySelector(".post-formula[title]")?.textContent).toBe(
    "\\unknown{x}",
  );
  expect(container.querySelector("a,img")).toBeNull();
});

test.each(["tex extra", "LaTeX extra"])(
  "keeps the complete %s fence as code when quoting",
  (info) => {
    environment.android = false;
    const { container } = render(
      <MarkdownMath value="inline">
        <Workspace message={"~~~" + info + "\na^2\n~~~"} />
      </MarkdownMath>,
    );
    expect(container.querySelector(".katex")).toBeNull();
    expect(container.querySelector("pre code")?.textContent).toBe("a^2");
    const post = container.querySelector<HTMLElement>(".published-post");
    if (!post) throw Error("missing post");
    const range = document.createRange();
    range.selectNodeContents(post);
    expect(quoteSelection(range, post)).toBe(
      "> ```" + info + "\n> a^2\n> ```\n\n",
    );
  },
);

test("searches an entire phrase through an inline formula", () => {
  environment.android = false;
  const { container } = render(
    <MarkdownMath value="inline">
      <Workspace message="Area $x^2$ now" />
    </MarkdownMath>,
  );
  const [range] = searchPostRanges(container, /Area \$x\^2\$ now/gu);
  expect(range?.toString()).toMatch(/^Area .* now$/u);
  const formula = container.querySelector(".post-formula");
  if (!formula) throw Error("missing formula");
  expect(range.intersectsNode(formula)).toBe(true);
  expect(searchPostRanges(container, /x\^2/gu)).toHaveLength(1);
});
test.each([
  ["Use \\$x$ literally.", "> Use &#36;x&#36; literally.\n\n"],
  ["~~~tex\n~~~", "> ```tex\n> ```\n\n"],
  ["~~~tex\n\n~~~", "> ```tex\n>\n> ```\n\n"],
  ["Area ($ x $) now.", "> Area ($ x $) now.\n\n"],
  [
    "Before\n\n~~~tex\n \n~~~\n\nAfter",
    "> Before\n>\n> ```tex\n>  \n> ```\n>\n> After\n\n",
  ],
  ["~~~tex\nx^2\n\n~~~", "> ```tex\n> x^2\n>\n> ```\n\n"],
])("quotes the literal source in %s", (message, expected) => {
  environment.android = false;
  const { container } = render(
    <MarkdownMath value="inline">
      <Workspace message={message} />
    </MarkdownMath>,
  );
  const post = container.querySelector<HTMLElement>(".published-post");
  if (!post) throw Error("missing post");
  const range = document.createRange();
  range.selectNodeContents(post);
  expect(quoteSelection(range, post)).toBe(expected);
});

test("quotes across an Android formula preview without its controls", () => {
  environment.android = true;
  const { container } = render(
    <MarkdownMath value="inline">
      <Workspace message={"Before\n\n~~~tex\nx^2\n~~~\n\nAfter"} />
    </MarkdownMath>,
  );
  const post = container.querySelector<HTMLElement>(".published-post");
  if (!post) throw Error("missing post");
  expect(post.querySelector(".post-code-preview [data-formula]")).toBeTruthy();
  const range = document.createRange();
  range.selectNodeContents(post);
  expect(quoteSelection(range, post)).toBe(
    "> Before\n>\n> ```tex\n> x^2\n> ```\n>\n> After\n\n",
  );
});

test("card introduction, body and fields follow the workspace inline TeX setting", () => {
  const cards = [
    {
      pretext: "Before $a$",
      text: "Body $b$",
      fields: [{ value: "Field $c$", short: false }],
    },
  ];
  const view = (enabled: boolean) => (
    <MarkdownMath value={enabled ? "inline" : undefined}>
      <PublishedPostCards cards={cards} authorName="Bot" locale="en" />
    </MarkdownMath>
  );
  const { container, rerender } = render(view(false));
  expect(container.querySelectorAll(".katex")).toHaveLength(0);
  rerender(view(true));
  expect(
    container.querySelectorAll(".post-formula-inline .katex"),
  ).toHaveLength(3);
  rerender(view(false));
  expect(container.querySelectorAll(".katex")).toHaveLength(0);
});

test.each([false, true])(
  "searches the authored math fence (Android %s)",
  (android) => {
    environment.android = android;
    const { container } = render(
      <MarkdownMath value="inline">
        <Workspace message={"~~~tex\nx^2\n~~~"} />
      </MarkdownMath>,
    );
    expect(searchPostRanges(container, /~~~tex/gu)).toHaveLength(1);
    expect(searchPostRanges(container, /```tex/gu)).toHaveLength(0);
  },
);

test("inline TeX renders on early WebViews without resize observation", () => {
  environment.android = true;
  vi.stubGlobal("ResizeObserver", undefined);
  const { container } = render(
    <MarkdownMath value="inline">
      <Workspace message="Area $x^2$" />
    </MarkdownMath>,
  );
  expect(container.querySelector(".post-formula-inline .katex")).toBeTruthy();
});

// The queue intentionally reuses one idle worker across readers.
const diagramRequests = vi.fn();
function observeMermaid(viewport = { width: 670, height: 640 }) {
  const requests = diagramRequests.mockClear();
  let resizeStage = () => {};
  let resizeReader: (size: typeof viewport) => void;
  let resizePreview: (width: number) => void;
  let intersect: (visible: boolean) => void;
  const stop = vi.fn();
  const revoke = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private seen: (events: { isIntersecting: boolean }[]) => void,
      ) {}
      observe() {
        intersect = (isIntersecting) => this.seen([{ isIntersecting }]);
        intersect(true);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(
        private resized: (
          events: { contentRect: { width: number; height: number } }[],
        ) => void,
      ) {}
      observe(el: HTMLElement) {
        if (el.matches(".post-diagram"))
          resizePreview = (width) =>
            this.resized([{ contentRect: { ...viewport, width } }]);
        if (el.matches(".diagram-content"))
          resizeReader = (size) => this.resized([{ contentRect: size }]);
        if (el.matches(".media-stage"))
          resizeStage = () => this.resized([{ contentRect: viewport }]);
        if (el.matches(".post-diagram,.diagram-content"))
          this.resized([{ contentRect: viewport }]);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "Worker",
    class {
      onmessage!: (event: { data: unknown }) => void;
      terminate = stop;
      postMessage(req: { text: string; width: number }) {
        requests(req);
        queueMicrotask(() =>
          this.onmessage({
            data:
              req.width === 798
                ? { error: "limit" }
                : req.text === "invalid" || req.text.endsWith("A-->B[")
                  ? { error: "invalid" }
                  : {
                      svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>Request</text></svg>',
                      width: 400,
                      height: req.text.startsWith("sequenceDiagram")
                        ? 3750
                        : 125,
                      type: "flowchart",
                    },
          }),
        );
      }
    },
  );
  let urls = 0;
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL() {
        return `blob:test${++urls}`;
      }
      static revokeObjectURL = revoke;
    },
  );
  return {
    requests,
    revoke,
    stop,
    resizeStage: () => resizeStage(),
    resizeReader: (size: typeof viewport) => resizeReader(size),
    intersect: (visible: boolean) => intersect(visible),
    resizePreview: (width: number) => resizePreview(width),
  };
}

test("Mermaid respects Android clipboard changes and edit lifetime, search and quote use the fence", async () => {
  const { requests, revoke } = observeMermaid();
  const source = "graph LR\n  A[Request] --> B";
  const message = `Before\n\n~~~mermaid\n${source}\n~~~\n\nAfter`;
  const { container, rerender } = render(<Workspace message={message} />);
  const anchor = await screen.findByRole("button", { name: "Open diagram" });
  expect(requests).toHaveBeenCalledWith({ text: source, width: 668 });
  const post = container.querySelector<HTMLElement>(".published-post");
  if (!post) throw Error("missing post");
  const range = document.createRange();
  range.selectNodeContents(post);
  expect(quoteSelection(range, post)).toBe(
    "> Before\n>\n> ```mermaid\n> graph LR\n>   A[Request] --> B\n> ```\n>\n> After\n\n",
  );
  expect(searchPostRanges(post, /Request/g)).toHaveLength(0);
  fireEvent.click(anchor);
  const dialog = screen.getByRole("dialog", { name: "Diagram" });
  const ui = within(dialog);
  const menu = (detail: string) =>
    document.dispatchEvent(
      new CustomEvent("ummka-zoom", { cancelable: true, detail }),
    );
  act(() => {
    expect(menu("zoom-in")).toBe(false);
  });
  expect(ui.getByText("156%")).toBeTruthy();
  act(() => {
    expect(menu("zoom-out")).toBe(false);
  });
  expect(ui.getByText("125%")).toBeTruthy();
  act(() => {
    expect(menu("zoom-reset")).toBe(false);
  });
  expect(ui.getByText("100%")).toBeTruthy();
  fireEvent.click(ui.getByTitle("Fit or show at original size"));
  expect(ui.queryByRole("button", { name: "Copy code" })).toBeNull();
  fireEvent.click(ui.getByRole("button", { name: "Zoom in" }));
  fireEvent.click(ui.getByRole("button", { name: "Source" }));
  expect(menu("zoom-in")).toBe(true);
  expect(dialog.querySelector("code")?.textContent).toBe(source);
  policy(true);
  fireEvent.click(ui.getByRole("button", { name: "Copy code" }));
  await waitFor(() => expect(write).toHaveBeenCalledWith(source));
  ui.getByRole("button", { name: "Copy code" }).focus();
  policy(false);
  expect(ui.queryByRole("button", { name: "Copy code" })).toBeNull();
  expect(document.activeElement).toBe(
    ui.getByRole("region", { name: "Source" }),
  );
  fireEvent.click(ui.getByRole("button", { name: "Diagram" }));
  expect(ui.getByText("156%")).toBeTruthy();
  rerender(<Workspace message="updated" />);
  expect(dialog.isConnected).toBe(false);
  expect(menu("zoom-reset")).toBe(true);
  expect(revoke).toHaveBeenCalledWith("blob:test1");
});

test("Markdown reader scopes diagram to its section, closes one level, repaints on theme change and leaves invalid source", async () => {
  environment.android = false;
  const { requests, revoke } = observeMermaid();
  const message =
    "## Review\n\n~~~Mermaid\ngraph LR\nA-->B\n~~~\n\n~~~mermaid\ninvalid\n~~~";
  const cancel = vi.fn();
  const view = render(
    <dialog open onCancel={cancel}>
      <PublishedPostBody
        message={message}
        locale="en"
        authorName=""
        inlineBlocks
        documentName="plan.md"
        documentSpacing
      />
    </dialog>,
  );
  const anchor = await screen.findByRole("button", {
    name: "Open diagram. Review",
  });
  expect(await screen.findByText("Invalid Mermaid syntax")).toBeTruthy();
  expect(screen.getByText("invalid")).toBeTruthy();
  fireEvent.click(anchor);
  const dialog = screen.getByRole("dialog", { name: "Diagram" });
  expect(within(dialog).getByText("plan.md")).toBeTruthy();
  const root = document.documentElement;
  const previous = root.getAttribute("data-appearance");
  try {
    root.dataset.appearance = "dark";
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:test1"));
    expect(requests).toHaveBeenCalledTimes(2);
    expect(dialog.querySelector("img")?.getAttribute("src")).toBe("blob:test2");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(cancel).not.toHaveBeenCalled();
    expect(dialog.isConnected).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(anchor));
    fireEvent.click(anchor);
    view.unmount();
    expect(document.querySelector(".diagram-dialog")).toBeNull();
    expect(revoke).toHaveBeenCalledWith("blob:test2");
  } finally {
    if (previous === null) root.removeAttribute("data-appearance");
    else root.dataset.appearance = previous;
  }
});

test("failed diagrams observe Android clipboard policy in the timeline and when reopened in a file", async () => {
  observeMermaid();
  const message = "~~~mermaid\ninvalid\n~~~";
  for (const documentName of [undefined, "test.md"]) {
    const view = render(
      <PublishedPostBody
        message={message}
        locale="en"
        authorName="Ada"
        documentName={documentName}
        inlineBlocks={!!documentName}
      />,
    );
    const code = await screen.findByText("invalid");
    const copy = () =>
      code.dispatchEvent(
        new Event("copy", { cancelable: true, bubbles: true }),
      );
    expect(copy()).toBe(false);
    policy(true);
    expect(copy()).toBe(true);
    const range = document.createRange();
    range.selectNodeContents(code);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    policy(false);
    expect(selection?.rangeCount).toBe(0);
    expect(copy()).toBe(false);
    view.unmount();
  }
});

test("keyboard users can pan an enlarged diagram in both axes", async () => {
  environment.android = false;
  observeMermaid();
  render(<Workspace message={"~~~mermaid\nflowchart LR\nA-->B\n~~~"} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open diagram" }));
  const dialog = screen.getByRole("dialog", { name: "Diagram" });
  const stage = dialog.querySelector(".media-stage");
  const img = within(dialog).getByRole("img");
  if (!stage) throw Error("missing stage");
  Object.defineProperties(stage, {
    clientWidth: { value: 400 },
    clientHeight: { value: 100 },
  });
  Object.defineProperties(img, {
    offsetWidth: { value: 400 },
    offsetHeight: { value: 125 },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Zoom in" }));
  const centered = img.style.transform;
  fireEvent.keyDown(stage, { key: "ArrowRight" });
  fireEvent.keyDown(stage, { key: "ArrowDown" });
  expect(img.style.transform).toContain("translate(-40px, -40px)");
  fireEvent.keyDown(stage, { key: "ArrowUp" });
  fireEvent.keyDown(stage, { key: "ArrowLeft" });
  expect(img.style.transform).toBe(centered);
});

test("a search match outlines the preview and highlights only matching source text", async () => {
  environment.android = false;
  observeMermaid();
  const body = (highlight: RegExp | null) => (
    <PublishedPostBody
      message={"~~~mermaid\ngraph LR\n A[Request]-->B\n~~~"}
      highlight={highlight}
      locale="en"
      authorName="Ada"
    />
  );
  const view = render(body(/Request/g));
  const opener = await screen.findByRole("button", { name: "Open diagram" });
  expect(opener.closest("[data-match]")).not.toBeNull();
  expect(searchPostRanges(view.container, /Request/g)).toHaveLength(0);
  fireEvent.click(opener);
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  expect(document.querySelector(".diagram-dialog mark")?.textContent).toBe(
    "Request",
  );
  view.rerender(body(null));
  expect(opener.closest("[data-match]")).toBeNull();
  expect(document.querySelector(".diagram-dialog mark")).toBeNull();
});

test.each([
  [360, 160, "72%"],
  [670, 160, "75%"],
] as const)(
  "initial view stays legible at %i px and Fit shows the full diagram",
  async (width, height, expected) => {
    environment.android = false;
    observeMermaid({ width, height });
    render(<Workspace message={"~~~mermaid\ngraph LR\nA-->B\n~~~"} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open diagram" }),
    );
    const fit = screen.getByTitle("Fit or show at original size");
    expect(fit.textContent).toBe(expected);
    fireEvent.click(fit);
    expect(fit.textContent).toBe(width === 360 ? "51%" : "38%");
  },
);
test("wheel zoom anchors the pointer and ordinary scrolling pans within the diagram bounds", async () => {
  environment.android = false;
  observeMermaid();
  render(<Workspace message={"~~~mermaid\ngraph LR\nA-->B\n~~~"} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open diagram" }));
  const dialog = screen.getByRole("dialog", { name: "Diagram" });
  const stage = dialog.querySelector(".media-stage");
  const img = within(dialog).getByRole("img");
  if (!stage) throw Error("missing stage");
  Object.defineProperties(stage, {
    clientWidth: { value: 400 },
    clientHeight: { value: 100 },
  });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 100),
  );
  Object.defineProperties(img, {
    offsetWidth: { value: 400 },
    offsetHeight: { value: 125 },
  });
  fireEvent.wheel(stage, {
    ctrlKey: true,
    clientX: 300,
    clientY: 75,
    deltaY: -Math.log(2) * 100,
  });
  expect(img.style.transform).toBe("translate(-100px, -25px) scale(2.5)");
  fireEvent.wheel(stage, { deltaX: 45, deltaY: 30 });
  expect(img.style.transform).toBe("translate(-145px, -55px) scale(2.5)");
  fireEvent.wheel(stage, { deltaX: -900, deltaY: 500 });
  expect(img.style.transform).toBe("translate(300px, -106.25px) scale(2.5)");
});

test("the diagram owns Android Back without another workspace destination", async () => {
  observeMermaid({ width: 1180, height: 780 });
  const listen = vi.mocked(onBackButtonPress);
  listen.mockClear();
  render(<Workspace message={"~~~mermaid\ngraph LR\nA-->B\n~~~"} />);
  const open = await screen.findByRole("button", { name: "Open diagram" });
  expect(listen).not.toHaveBeenCalled();
  fireEvent.click(open);
  const viewer = await screen.findByRole("dialog", { name: "Diagram" });
  await waitFor(() => expect(listen).toHaveBeenCalledOnce());
  const subscription = await listen.mock.results[0].value;
  await act(async () => listen.mock.calls[0][0]({ canGoBack: false }));
  await waitFor(() => expect(subscription.unregister).toHaveBeenCalledOnce());
  expect(viewer.isConnected).toBe(false);
  expect(document.activeElement).toBe(open);
});

test("quotes only the selected lines of readable Mermaid code with fence metadata", async () => {
  environment.android = false;
  observeMermaid();
  const { container } = render(
    <Workspace message={"~~~mermaid sample\ngraph LR\nA-->B[\n~~~"} />,
  );
  await screen.findByText("Invalid Mermaid syntax");
  const post = container.querySelector<HTMLElement>(".published-post");
  const text = post?.querySelector("code")?.firstChild;
  if (!post || !(text instanceof Text)) throw Error("missing Mermaid code");
  const range = document.createRange();
  range.setStart(text, "graph LR\n".length);
  range.setEnd(text, text.length);
  expect(quoteSelection(range, post)).toBe(
    "> ```mermaid sample\n> A-->B[\n> ```\n\n",
  );
  range.selectNodeContents(post);
  expect(quoteSelection(range, post)).toBe(
    "> ```mermaid sample\n> graph LR\n> A-->B[\n> ```\n\n",
  );
});

test("Fit contains tall sequences below 20% and Source has its own keyboard scroll region", async () => {
  environment.android = true;
  observeMermaid({ width: 360, height: 396 });
  render(
    <Workspace
      message={`~~~mermaid\nsequenceDiagram\n${"A->>B: Ping\n".repeat(100)}~~~`}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open diagram" }));
  const fit = screen.getByTitle("Fit or show at original size");
  expect(fit.textContent).toBe("72%");
  fireEvent.click(fit);
  expect(fit.textContent).toBe("8%");
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(fit.textContent).toBe("10%");
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  const source = screen.getByRole("region", { name: "Source" });
  expect(source.tabIndex).toBe(0);
  expect(source.querySelector("code")?.textContent).toContain(
    "sequenceDiagram",
  );
});

test("zoom commands retain the panned center and a larger stage clamps the edges", async () => {
  environment.android = false;
  const { resizeStage } = observeMermaid();
  render(<Workspace message={"~~~mermaid\ngraph LR\nA-->B\n~~~"} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open diagram" }));
  const dialog = screen.getByRole("dialog", { name: "Diagram" });
  const stage = dialog.querySelector(".media-stage");
  const img = within(dialog).getByRole("img");
  if (!stage) throw Error("missing stage");
  let size = 300;
  Object.defineProperties(stage, {
    clientWidth: { get: () => size },
    clientHeight: { get: () => size },
  });
  Object.defineProperties(img, {
    offsetWidth: { value: 400 },
    offsetHeight: { value: 400 },
  });
  fireEvent.keyDown(stage, { key: "ArrowRight" });
  fireEvent.keyDown(stage, { key: "ArrowDown" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Zoom in" }));
  expect(img.style.transform).toBe("translate(-50px, -50px) scale(1.5625)");
  size = 605;
  resizeStage();
  expect(img.style.transform).toBe("translate(-10px, -10px) scale(1.5625)");
});

test("offscreen diagrams retain their frame and defer resize work until visible", async () => {
  const { requests, resizePreview, intersect } = observeMermaid();
  render(<Workspace message={"~~~mermaid\ngraph LR\nA-->B\n~~~"} />);
  const button = await screen.findByRole("button", { name: "Open diagram" });
  const image = button.querySelector("img");
  expect(requests).toHaveBeenCalledTimes(1);
  vi.useFakeTimers();
  try {
    act(() => intersect(false));
    act(() => resizePreview(480));
    act(() => vi.advanceTimersByTime(150));
    expect(requests).toHaveBeenCalledTimes(1);
    expect(image?.src).toBe("blob:test1");
    act(() => intersect(true));
    await act(() => vi.advanceTimersByTimeAsync(150));
    expect(requests).toHaveBeenCalledTimes(2);
    expect(requests).toHaveBeenLastCalledWith({
      text: "graph LR\nA-->B",
      width: 478,
    });
    expect(image?.src).toBe("blob:test2");
    act(() => intersect(false));
    act(() => intersect(true));
    act(() => vi.advanceTimersByTime(150));
    expect(requests).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("double tapping an oversized diagram toggles its measured fit and anchored detail", async () => {
  environment.android = true;
  observeMermaid({ width: 360, height: 246 });
  render(
    <Workspace message={"~~~mermaid\nsequenceDiagram\nA->>B: Ping\n~~~"} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open diagram" }));
  const img = within(screen.getByRole("dialog")).getByRole("img");
  const stage = img.parentElement;
  if (!stage) throw Error("missing stage");
  stage.setPointerCapture = vi.fn();
  const tap = (clientX = 180, pointerType = "touch") => {
    const pointer = {
      pointerId: 1,
      pointerType,
      button: 0,
      clientX,
      clientY: 85,
    };
    fireEvent.pointerDown(stage, pointer);
    fireEvent.pointerUp(stage, pointer);
  };
  Object.defineProperties(stage, {
    clientWidth: { value: 360 },
    clientHeight: { value: 150 },
  });
  Object.defineProperties(img, {
    offsetWidth: { value: 400 },
    offsetHeight: { value: 3750 },
  });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 360, 150),
  );
  const zoom = screen.getByRole("button", { name: "Zoom in" });
  fireEvent.click(zoom);
  fireEvent.click(zoom);
  const fit = screen.getByTitle("Fit or show at original size");
  expect(fit.textContent).toBe("113%");
  tap(40, "mouse");
  tap(260, "mouse");
  expect(fit.textContent).toBe("113%");
  fireEvent.dblClick(stage, { clientX: 260, clientY: 85 });
  expect(fit.textContent).toBe("4%");
  fireEvent.click(zoom);
  expect(fit.textContent).toBe("5%");
  fireEvent.dblClick(stage, { clientX: 260, clientY: 85 });
  expect(fit.textContent).toBe("4%");
  tap(60);
  tap(179);
  expect(fit.textContent).toBe("4%");
  tap();
  expect(fit.textContent).toBe("200%");
  tap();
  tap();
  expect(fit.textContent).toBe("4%");
  tap();
  tap();
  expect(fit.textContent).toBe("200%");
  expect(img.style.transform).toBe("translate(0px, -490px) scale(2)");
});

test("only overflowing failed Mermaid code needs a named keyboard scroll target", async () => {
  environment.android = true;
  observeMermaid();
  const width = vi
    .spyOn(HTMLElement.prototype, "scrollWidth", "get")
    .mockImplementation(function (this: HTMLElement) {
      return this.matches(".diagram-error pre") ? 4000 : 0;
    });
  try {
    render(
      <Workspace
        message={`~~~mermaid\ngraph LR\n${"x".repeat(400)}A-->B[\n~~~`}
      />,
    );
    const region = await screen.findByRole("region", {
      name: "Source (Mermaid)",
    });
    expect(region.tabIndex).toBe(0);
    expect(region.tagName).toBe("PRE");
    expect(screen.getByText("Invalid Mermaid syntax")).toBeTruthy();
  } finally {
    width.mockRestore();
  }
});

test("Fit follows rotation while manual zoom retains magnification", async () => {
  const portrait = { width: 360, height: 696 };
  const { resizeReader } = observeMermaid(portrait);
  render(
    <Workspace message={"~~~mermaid\nsequenceDiagram\nA->>B: Ping\n~~~"} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open diagram" }));
  const fit = screen.getByTitle("Fit or show at original size");
  fireEvent.click(fit);
  expect(fit.textContent).toBe("16%");
  act(() => resizeReader({ width: 800, height: 299 }));
  expect(fit.textContent).toBe("5%");
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(fit.textContent).toBe("6%");
  act(() => resizeReader(portrait));
  expect(fit.textContent).toBe("6%");
});

test("zoom limits retain keyboard focus and the diagram still receives arrow keys", async () => {
  observeMermaid({ width: 360, height: 396 });
  render(
    <Workspace message={"~~~mermaid\nsequenceDiagram\nA->>B: Ping\n~~~"} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open diagram" }));
  const dialog = screen.getByRole("dialog");
  const img = within(dialog).getByRole("img");
  const stage = img.parentElement;
  if (!stage) throw Error("missing stage");
  Object.defineProperties(stage, {
    clientWidth: { value: 360 },
    clientHeight: { value: 300 },
  });
  Object.defineProperties(img, {
    offsetWidth: { value: 400 },
    offsetHeight: { value: 3750 },
  });
  for (const name of ["Zoom in", "Zoom out"]) {
    const control = within(dialog).getByRole("button", { name });
    control.focus();
    for (let i = 0; i < 20; i++) fireEvent.click(control);
    expect(control.getAttribute("aria-disabled")).toBe("true");
    expect(control.matches(":disabled")).toBe(false);
    expect(document.activeElement).toBe(control);
    expect(fireEvent.keyDown(control, { key: "ArrowDown" })).toBe(false);
  }
});

test.each([true, false])(
  "responsive layout failure keeps the live reader and opener, dismiss during failure: %s",
  async (dismiss) => {
    const { resizePreview, requests, revoke } = observeMermaid({
      width: 400,
      height: 780,
    });
    render(<Workspace message={"~~~mermaid\ngraph LR\nA-->B\n~~~"} />);
    const button = await screen.findByRole("button", { name: "Open diagram" });
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog");
    const zoom = within(dialog).getByRole("button", { name: "Zoom in" });
    zoom.focus();
    act(() => resizePreview(800));
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(2));
    expect(revoke).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("img").getAttribute("src")).toBe(
      "blob:test1",
    );
    expect(document.activeElement).toBe(zoom);
    const close = async () => {
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
      await waitFor(() => expect(document.activeElement).toBe(button));
    };
    if (dismiss) await close();
    act(() => resizePreview(400));
    await waitFor(() =>
      expect(button.querySelector("img")?.getAttribute("src")).toBe(
        "blob:test2",
      ),
    );
    if (!dismiss) {
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(document.activeElement).toBe(zoom);
      await close();
    }
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test.each(["graph LR\nA-->B", "invalid"])(
  "keeps the original Mermaid tag in quotes for %s",
  async (text) => {
    observeMermaid();
    const { container } = render(
      <Workspace message={`~~~MeRmAiD\n${text}\n~~~`} />,
    );
    await (text === "invalid"
      ? screen.findByText("Invalid Mermaid syntax")
      : screen.findByRole("button", { name: "Open diagram" }));
    const post = container.querySelector<HTMLElement>(".published-post");
    if (!post) throw Error("missing Mermaid post");
    const range = document.createRange();
    range.selectNodeContents(post);
    expect(quoteSelection(range, post)).toBe(
      "> ```MeRmAiD\n> " + text.replaceAll("\n", "\n> ") + "\n> ```\n\n",
    );
  },
);

test("rotating in Source does not clamp the hidden diagram to its center", async () => {
  const { resizeReader, resizeStage } = observeMermaid({
    width: 360,
    height: 396,
  });
  render(
    <Workspace message={"~~~mermaid\nsequenceDiagram\nA->>B: Ping\n~~~"} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open diagram" }));
  const dialog = within(screen.getByRole("dialog"));
  const img = dialog.getByRole("img");
  const stage = img.parentElement;
  if (!stage) throw Error("missing stage");
  let height = 300;
  Object.defineProperties(stage, {
    clientWidth: { value: 360 },
    clientHeight: { get: () => height },
  });
  Object.defineProperties(img, {
    offsetWidth: { value: 400 },
    offsetHeight: { get: () => (height ? 3750 : 0) },
  });
  fireEvent.keyDown(stage, { key: "ArrowDown" });
  fireEvent.keyDown(stage, { key: "ArrowDown" });
  fireEvent.keyDown(stage, { key: "ArrowDown" });
  expect(img.style.transform).toContain("-120px");
  fireEvent.click(dialog.getByRole("button", { name: "Source" }));
  height = 0;
  act(() => resizeReader({ width: 800, height: 300 }));
  fireEvent.click(dialog.getByRole("button", { name: "Diagram" }));
  height = 205;
  resizeStage();
  expect(img.style.transform).toBe("translate(0px, -125px) scale(0.75)");
});
