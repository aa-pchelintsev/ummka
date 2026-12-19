import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { useComposerHeight } from "./use-composer-height.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Composer({ text, files = false }: { text: string; files?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useComposerHeight(ref, text, false);
  return (
    <main className="channels-conversation" style={{ paddingBottom: 0 }}>
      <div className="draft-wrap">
        <div className="draft-box">
          {files && <div className="composer-format-row" />}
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

test("a short keyboard viewport reserves formatting, one text line and Send before sizing files", () => {
  vi.spyOn(CSS, "supports").mockReturnValue(true);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
  // Of 260px the app and channel headers occupy 97px.
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(163);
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
      if (this.matches(".draft-attachments")) return Math.min(children, 58);
      // Borders, margins, toolbar padding and the typing indicator.
      return children + (this.matches(".draft-wrap") ? 49 : 0);
    },
  );
  const { container } = render(<Composer files text={"Line\n".repeat(60)} />);
  const files = container.querySelector<HTMLElement>(".draft-attachments");
  expect(files?.style.getPropertyValue("--draft-files-limit")).toBe("18px");
  expect(
    files?.parentElement?.style.getPropertyValue("--draft-text-limit"),
  ).toBe("20px");
});
