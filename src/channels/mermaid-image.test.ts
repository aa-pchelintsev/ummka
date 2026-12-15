import { expect, it } from "vitest";
import { diagramImage } from "./mermaid-image.ts";

const frame = `<svg xmlns="http://www.w3.org/2000/svg" class="pele-flowchart">
<g class="pele-edge"><path class="pele-marker" d="M10,4L2,0L2,8Z"/><path class="pele-marker" d="M3,0L8,8"/></g>
<g class="pele-node ummka-decision"><rect/></g>
<g class="pele-edge-label"><rect x="10" y="12" width="21" height="20"/><text>Да</text></g></svg>`;

it("keeps decision, label centers and non-arrow markers in both themes", () => {
  for (const mode of ["light", "dark"] as const) {
    const doc = new DOMParser().parseFromString(
      diagramImage(frame, mode),
      "image/svg+xml",
    );
    expect(doc.querySelector(".pele-node rect")?.getAttribute("fill")).toBe(
      mode === "dark" ? "#121a25" : "#ffffff",
    );
    expect(doc.querySelector("rect")?.getAttribute("stroke-dasharray")).toBe(
      "4 3",
    );
    expect(doc.querySelector("path")?.getAttribute("transform")).toBe(
      "translate(2 4) rotate(0)",
    );
    expect(doc.querySelector("path + path")?.getAttribute("d")).toBe(
      "M3,0L8,8",
    );
    expect(doc.querySelector(".pele-edge-label rect")?.getAttribute("x")).toBe(
      "4.5",
    );
    expect(doc.querySelector("text")?.textContent).toBe("Да");
  }
});
it.each(["script", "image", "foreignObject", "a"])(
  "rejects unexpected %s elements",
  (tag) => {
    expect(() =>
      diagramImage(frame.replace("</svg>", `<${tag}/></svg>`), "light"),
    ).toThrow();
  },
);
