import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { useComposerHeight } from "./use-composer-height.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Composer({ text }: { text: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useComposerHeight(ref, text, false);
  return (
    <main className="channels-conversation" style={{ paddingBottom: 0 }}>
      <div className="draft-wrap">
        <div className="draft-box">
          <textarea
            ref={ref}
            readOnly
            value={text}
            style={{ lineHeight: "20px" }}
          />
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
