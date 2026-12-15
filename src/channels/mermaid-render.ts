import { PeleError, parse, render } from "pele";

export type DiagramRequest = { text: string; width: number };
export type DiagramResult =
  | { svg: string; width: number; height: number; type: string }
  | { error: "invalid" | "limit" | "unavailable" };

const decisions = new Set(["diamond", "diam", "decision", "question"]);

export function drawDiagram({ text, width }: DiagramRequest): DiagramResult {
  try {
    const model = parse(text, {
      limit: 50_000,
      maxEdges: 500,
      config: {
        flowchart: { curve: "step", rankSpacing: 72, nodeSpacing: 36 },
      },
    });
    if (model.type === "flowchart") {
      for (const node of model.nodes.values()) {
        if (node.type && decisions.has(node.type)) {
          node.type = "square";
          node.classes.push("ummka-decision");
        }
      }
    }
    const options = {
      fontSize: 15,
      fontFamily: "-apple-system, Arial, sans-serif",
      padding: 16,
      links: false,
      images: false,
      responsive: false,
      outputLimit: 4_000_000,
    };
    let frame = render(model, options);
    // Keep the author's direction until fitting would shrink 15px labels below 10.5px.
    if (width < frame.width * 0.7)
      frame = render(model, { ...options, maxWidth: width });
    const { svg, width: w, height: h, type } = frame;
    if (!(w > 0 && h > 0 && w <= 32768 && h <= 32768))
      return { error: "limit" };
    return { svg, width: w, height: h, type };
  } catch (error) {
    if (error instanceof PeleError)
      return { error: error.code === "limit" ? "limit" : "invalid" };
    return { error: "unavailable" };
  }
}
