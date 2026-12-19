import { cleanup, render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { useComposerHeight } from "./use-composer-height.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Composer({
  text,
  files = false,
  format = false,
  thread = false,
}: {
  text: string;
  files?: boolean;
  format?: boolean;
  thread?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useComposerHeight(ref, text, false);
  const draft = (
    <div className="draft-wrap">
      <div className="draft-box">
        {format && <div className="composer-format-row" />}
        <textarea
          ref={ref}
          readOnly
          value={text}
          style={{ lineHeight: "20px", minHeight: "27px" }}
        />
        {files && (
          <ul className="draft-attachments">
            {["a", "b", "c", "d", "e"].map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        )}
        <button type="button" className="draft-send">
          Send
        </button>
      </div>
    </div>
  );
  return thread ? (
    <main className="channels-thread" style={{ paddingBottom: 0 }}>
      <div className="channels-pane-body">
        <div className="thread-window">
          <div className="timeline-frame" />
          {draft}
        </div>
      </div>
    </main>
  ) : (
    <main className="channels-conversation" style={{ paddingBottom: 0 }}>
      {draft}
    </main>
  );
}

test("a restored draft grows and shrinks without field-sizing or ResizeObserver", () => {
  vi.spyOn(Element.prototype, "after").mockImplementation(() => {
    throw Error("Element.after is unavailable in Chrome 51");
  });
  vi.spyOn(CSS, "supports").mockReturnValue(false);
  vi.stubGlobal("ResizeObserver", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(320);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLTextAreaElement) {
      if (!(this instanceof HTMLTextAreaElement)) return 0;
      return this.value.split("\n").length * 20;
    },
  );
  const { container, rerender } = render(<Composer text={"First\nSecond\n"} />);
  const field = container.querySelector("textarea");
  expect(field?.style.height).toBe("60px");
  expect(container.querySelectorAll("textarea")).toHaveLength(1);
  rerender(<Composer text="First" />);
  expect(field?.style.height).toBe("20px");
});

function shortViewport(height: number) {
  vi.stubGlobal("innerHeight", height);
  vi.spyOn(CSS, "supports").mockReturnValue(false);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
  // The app and channel headers occupy 97px.
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
    height - 97,
  );
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.offsetHeight;
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement): number {
      if (this.matches("textarea")) return 27;
      if (this.matches(".composer-format-row")) return 63;
      if (this.matches(".draft-send")) return 34;
      if (this.matches("li")) return 54;
      const children = Array.from(this.children).reduce(
        (sum, child) => sum + (child as HTMLElement).offsetHeight,
        0,
      );
      if (this.matches(".draft-attachments")) return Math.min(children, 58);
      // Borders, margins, toolbar padding and the typing indicator.
      return children + (this.matches(".draft-wrap") ? 49 : 0);
    },
  );
}

const long = "Line\n".repeat(60);
test.each([false, true])(
  "a wrapped toolbar and five files scroll to Send without ResizeObserver (thread %s)",
  async (thread) => {
    vi.stubGlobal("ResizeObserver", undefined);
    shortViewport(230);
    const { container, rerender } = render(
      <Composer thread={thread} text={long} />,
    );
    const wrap = container.querySelector<HTMLElement>(".draft-wrap");
    expect(wrap?.style.maxHeight).toBe("");
    rerender(<Composer thread={thread} files text={long} />);
    await waitFor(() => expect(wrap?.scrollTop).toBe(35));
    rerender(<Composer thread={thread} files format text={long} />);
    await waitFor(() => expect(wrap?.scrollTop).toBe(98));
    expect(wrap?.style.maxHeight).toBe("133px");
    expect(wrap?.style.overflowY).toBe("auto");
    expect(
      container.querySelector<HTMLElement>(".draft-attachments")?.offsetHeight,
    ).toBe(58);
    rerender(<Composer thread={thread} text={long} />);
    await waitFor(() => expect(wrap?.style.maxHeight).toBe(""));
  },
);

test.each([false, true])(
  "keyboard opening keeps a focused long draft visible (thread %s)",
  async (thread) => {
    vi.stubGlobal("ResizeObserver", undefined);
    shortViewport(500);
    const { container, rerender } = render(
      <Composer thread={thread} files format text={long} />,
    );
    const wrap = container.querySelector<HTMLElement>(".draft-wrap");
    const field = container.querySelector("textarea");
    if (!field || !wrap) throw Error("missing composer");
    field.focus();
    vi.spyOn(field, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 68 - wrap.scrollTop, 320, 27),
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(103);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(wrap.style.maxHeight).toBe("103px"));
    const rect = field.getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.bottom).toBeLessThanOrEqual(103);
    expect(document.activeElement).toBe(field);

    // Typing after scrolling back to the toolbar keeps both rows visible.
    wrap.scrollTop = 0;
    rerender(<Composer thread={thread} files format text={long + "a"} />);
    expect(wrap.scrollTop).toBe(0);
    // If scrolled past the field to Send, reveal the input on the next edit.
    wrap.scrollTop = 120;
    rerender(<Composer thread={thread} files format text={long + "ab"} />);
    expect(wrap.scrollTop).toBe(68);
  },
);

test("a growing thread notice reveals Send even after the feed has collapsed", async () => {
  shortViewport(390);
  const observed = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: () => void) {}
      observe(node: Element) {
        observed.set(node, this.callback);
      }
      disconnect() {
        observed.clear();
      }
    },
  );
  const { container, rerender } = render(
    <Composer thread files format text={long} />,
  );

  const wrap = container.querySelector(".draft-wrap");
  if (!wrap) throw Error("missing composer");
  const pane = wrap.closest<HTMLElement>(".channels-pane-body");
  if (!pane) throw Error("missing pane");
  Object.defineProperty(pane, "scrollHeight", { value: 263 });
  const notice = document.createElement("div");
  notice.className = "thread-view-status";
  notice.textContent = "Checking…";
  let height = 52;
  vi.spyOn(wrap, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, notice.isConnected ? height : 0, 390, 140),
  );
  wrap.before(notice);
  await waitFor(() => expect(observed.has(notice)).toBe(true));
  expect(pane.scrollTop).toBe(0);
  notice.textContent =
    "Checked. An earlier request may still mark the thread as read.";
  height = 98;
  const refit = observed.get(notice);
  if (!refit) throw Error("The composer must observe the mounted notice");
  refit();
  await waitFor(() => expect(pane.scrollTop).toBeGreaterThan(0));
  // Scroll back to Check and continue typing without changing the layout.
  const input = container.querySelector("textarea");
  if (!input) throw Error("missing field");
  input.focus();
  pane.scrollTop = 0;
  let inputTop = 150;
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 320, 200),
  );
  vi.spyOn(input, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, inputTop, 320, 24),
  );
  rerender(<Composer thread files format text={long + "a"} />);
  expect(pane.scrollTop).toBe(0);
  // Bold restores focus without native scrolling. The wrapper still
  // contains the caret, but the outer pane clips it below the keyboard.
  inputTop = 219;
  rerender(<Composer thread files format text={long + "a****"} />);
  expect(pane.scrollTop).toBeGreaterThan(0);
  notice.remove();
  await waitFor(() => expect(observed.has(notice)).toBe(false));
});
