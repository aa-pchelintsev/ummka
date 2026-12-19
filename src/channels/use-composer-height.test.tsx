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
  return (
    <main
      className={
        thread ? "channels-thread thread-window" : "channels-conversation"
      }
      style={{ paddingBottom: 0 }}
    >
      {thread && <div className="timeline-frame" />}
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
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement): number {
      if (this.matches("textarea")) return 27;
      if (this.matches(".composer-format-row")) return 35;
      if (this.matches(".draft-send")) return 34;
      if (this.matches("li")) return 54;
      const children = Array.from(this.children).reduce(
        (sum, child) => sum + (child as HTMLElement).offsetHeight,
        0,
      );
      if (this.matches(".draft-attachments"))
        return Math.min(children, parseFloat(this.style.maxHeight) || 58);
      // Borders, margins, toolbar padding and the typing indicator.
      return children + (this.matches(".draft-wrap") ? 49 : 0);
    },
  );
}

const long = "Line\n".repeat(60);
test("without ResizeObserver, adding files and opening formatting refits the same short draft", async () => {
  vi.stubGlobal("ResizeObserver", undefined);
  shortViewport(260);
  const { container, rerender } = render(<Composer text={long} />);
  rerender(<Composer files text={long} />);
  const files = container.querySelector<HTMLElement>(".draft-attachments");
  await waitFor(() => expect(files?.style.maxHeight).toBe("53px"));
  rerender(<Composer files format text={long} />);
  await waitFor(() => expect(files?.style.maxHeight).toBe("18px"));
  expect(
    files?.parentElement?.style.getPropertyValue("--draft-text-limit"),
  ).toBe("20px");
  rerender(<Composer files text={long} />);
  await waitFor(() => expect(files?.style.maxHeight).toBe("53px"));
});

test("a thread read notice takes space from files even when the feed has collapsed", async () => {
  shortViewport(300);
  const { container } = render(<Composer thread files format text={long} />);
  const files = container.querySelector<HTMLElement>(".draft-attachments");
  expect(files?.style.maxHeight).toBe("58px");
  const wrap = container.querySelector(".draft-wrap");
  if (!wrap) throw Error("missing composer");
  const notice = document.createElement("div");
  notice.className = "thread-view-status";
  vi.spyOn(wrap, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, notice.isConnected ? 44 : 0, 390, 140),
  );
  wrap.before(notice);
  await waitFor(() => expect(files?.style.maxHeight).toBe("14px"));
  notice.remove();
  await waitFor(() => expect(files?.style.maxHeight).toBe("58px"));
});
