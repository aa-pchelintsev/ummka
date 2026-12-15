// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { scheduleDiagram } from "./mermaid-queue.ts";
import { drawDiagram } from "./mermaid-render.ts";

const text =
  "flowchart LR\n A[Заявка] --> B{Всё верно?}\n B -->|Да| C[Готово]\n B -->|Нет| D[Уточнить данные]\n D --> A";
const request = { text, width: 660 };

it("lays out the same decision and both branches in wide and narrow columns", () => {
  const wide = drawDiagram(request);
  const small = drawDiagram({ ...request, width: 294 });
  for (const result of [wide, small]) {
    expect(result).toHaveProperty("type", "flowchart");
    if (!("svg" in result)) throw Error(result.error);
    for (const label of ["Заявка", "Всё верно?", "Готово", "Да", "Нет"])
      expect(result.svg).toContain(label);
    expect(result.svg).toContain("ummka-decision");
  }
  if ("svg" in wide && "svg" in small) {
    expect(wide.width).toBeGreaterThan(small.width);
    expect(small.height).toBeGreaterThan(wide.height);
  }
});

it.each(["diamond", "diam", "decision", "question"])(
  "styles the %s decision alias before routing edges",
  (shape) => {
    const result = drawDiagram({
      ...request,
      text: `flowchart LR\n A --> B@{shape: ${shape}, label: "Ready?"}`,
    });
    if (!("svg" in result)) throw Error(result.error);
    expect(result.svg).toContain("pele-shape-rect ummka-decision");
    expect(result.svg).not.toContain("pele-shape-diam");
  },
);

it("keeps the SVG passive and renders other diagram families", () => {
  const result = drawDiagram({
    text: 'flowchart TD\n A[User]-->B[Server]\n click A "https://example.org/"',
    width: 550,
  });
  if (!("svg" in result)) throw Error(result.error);
  expect(result.svg).not.toMatch(
    /<a\b|href=|example\.org|<script|<foreignObject/i,
  );
  expect(
    drawDiagram({
      ...request,
      text: "sequenceDiagram\n  Client->>Server: Hello",
    }),
  ).toHaveProperty("type", "sequence");
});

it("distinguishes syntax failures from resource limits", () => {
  expect(drawDiagram({ ...request, text: "graph LR\nA-->B[" })).toEqual({
    error: "invalid",
  });
  expect(drawDiagram({ ...request, text: "unknown\nhello" })).toEqual({
    error: "invalid",
  });
  expect(drawDiagram({ ...request, text: text.padEnd(50001, "x") })).toEqual({
    error: "limit",
  });
  expect(
    drawDiagram({ ...request, text: `graph TD\n${"A --> B\n".repeat(501)}` }),
  ).toEqual({ error: "limit" });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("serializes work, cancels stale blocks and discards late results after a timeout", () => {
  vi.useFakeTimers();
  const workers: MockWorker[] = [];
  class MockWorker {
    constructor() {
      workers.push(this);
    }
    terminate = vi.fn();
    postMessage = vi.fn();
    onmessage!: (event: { data: unknown }) => void;
  }
  vi.stubGlobal("Worker", MockWorker);
  const receive = vi.fn();
  const cancel = scheduleDiagram(request, receive);
  const skip = scheduleDiagram(request, receive);
  const failed = vi.fn();
  scheduleDiagram(request, failed);
  scheduleDiagram(request, receive);
  expect(workers).toHaveLength(1);
  skip();
  cancel();
  expect(workers[0].terminate).toHaveBeenCalled();
  workers[0].onmessage({ data: "late" });
  vi.advanceTimersByTime(3000);
  expect(failed).toHaveBeenCalledWith({ error: "unavailable" });
  expect(workers[1].terminate).toHaveBeenCalled();
  workers[1].onmessage({ data: "late" });
  expect(receive).not.toHaveBeenCalled();
  workers[2].onmessage({ data: "ready" });
  expect(receive).toHaveBeenCalledExactlyOnceWith("ready");
  vi.runAllTimers();
  expect(workers[2].terminate).toHaveBeenCalled();
});

it.each([
  ["sequenceDiagram", "A->>B: Ping", ""],
  ["classDiagram", "A --> B", ""],
  ["stateDiagram-v2\nstate Parent {", "A --> B", "}"],
  ["erDiagram", "A ||--|| B : owns", ""],
])("checks connections before laying out %s", (family, edge, end) => {
  const result = drawDiagram({
    text: family + "\n" + (edge + "\n").repeat(501) + end,
    width: 580,
  });
  expect(result).toEqual({ error: "limit" });
});
it("accepts a sequence exactly at the connection limit", () => {
  const frame = drawDiagram({
    text: "sequenceDiagram\n" + "A->>B: Ping\n".repeat(500),
    width: 580,
  });
  expect(frame).toHaveProperty("svg");
});

it("counts activated sequence arrows without charging activation, notes or control directives", () => {
  const source =
    "sequenceDiagram\nautonumber\nloop check\nNote over A,B: Waiting\n" +
    "A->>+B: Ping\nB-->>-A: Pong\n".repeat(250) +
    "end\n";
  expect(drawDiagram({ ...request, text: source })).toHaveProperty("svg");
  expect(drawDiagram({ ...request, text: source + "B->>A: More" })).toEqual({
    error: "limit",
  });
});
