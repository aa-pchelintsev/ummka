import { type DiagramModel, PeleError, parse, render } from "pele";

export type DiagramRequest = { text: string; width: number };
export type DiagramResult =
  | { svg: string; width: number; height: number; type: string }
  | { error: "invalid" | "limit" | "unavailable" };

const decisions = new Set(["diamond", "diam", "decision", "question"]);

const maxConnections = 500;

// Pele's parser enforces maxEdges for flowcharts only. Count each family's
// connections before layout, including the transitions inside compound states.
function connectionCount(model: DiagramModel): number {
  if ("edges" in model) return model.edges.length;
  if ("relationships" in model) return model.relationships.length;
  if (model.type === "state") {
    const pending = [...model.rootDoc];
    let count = 0;
    for (const entry of pending) {
      if (typeof entry === "string") continue;
      if (entry.stmt === "relation") count++;
      if (entry.stmt === "state" && entry.doc) pending.push(...entry.doc);
    }
    return count;
  }
  if ("relations" in model) return model.relations.length;
  switch (model.type) {
    case "sequence":
      // Notes may have two actors too. Unlike arrows they have a placement.
      return model.messages.filter(
        (message) =>
          message.from !== undefined &&
          message.to !== undefined &&
          message.placement === undefined,
      ).length;
    case "c4":
      return model.rels.length;
    case "sankey":
    case "wardley":
      return model.links.length;
    case "cynefin":
      return model.transitions.length;
    case "gitGraph": {
      let count = 0;
      for (const commit of model.commits.values())
        count += commit.parents.length;
      return count;
    }
    case "mindmap":
      return model.nodes.length - 1;
    case "treeView":
      return model.count - 1;
    case "ishikawa": {
      const nodes = model.root ? [model.root] : [];
      for (const node of nodes) nodes.push(...node.children);
      return nodes.length - 1;
    }
    default:
      return 0;
  }
}

export function drawDiagram({ text, width }: DiagramRequest): DiagramResult {
  try {
    const model = parse(text, {
      limit: 50_000,
      maxEdges: maxConnections,
      config: {
        flowchart: { curve: "step", rankSpacing: 72, nodeSpacing: 36 },
      },
    });
    if (connectionCount(model) > maxConnections) return { error: "limit" };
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
