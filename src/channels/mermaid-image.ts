import { type PaletteMode, resolvePalette } from "../appearance/palette.ts";

function attributes(element: Element, values: Record<string, string | number>) {
  for (const [key, value] of Object.entries(values))
    element.setAttribute(key, String(value));
}

// Pele draws a filled triangle from tip to base. Keep the original direction
// and leave a gap before the destination. Circle and cross markers keep their meaning.
function openArrow(path: Element, line: string) {
  const match =
    /^M([-.\d]+),([-.\d]+)L([-.\d]+),([-.\d]+)L([-.\d]+),([-.\d]+)Z$/.exec(
      path.getAttribute("d") ?? "",
    );
  if (!match) return;
  const [x, y, ax, ay, bx, by] = match.slice(1).map(Number);
  const cx = (ax + bx) / 2;
  const cy = (ay + by) / 2;
  const angle = (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
  attributes(path, {
    transform: `translate(${cx} ${cy}) rotate(${angle})`,
    d: "M0 0H5 M1 -4L5 0 1 4",
    fill: "none",
    stroke: line,
    "stroke-linejoin": "round",
  });
}

export function diagramImage(source: string, mode: PaletteMode) {
  const root = new DOMParser().parseFromString(
    source,
    "image/svg+xml",
  ).documentElement;
  if (
    !(root instanceof SVGSVGElement) ||
    root.querySelector("foreignObject,script,a,image")
  )
    throw Error("Invalid diagram");
  const palette = resolvePalette(mode);
  const dark = mode === "dark";
  const ink = dark ? "#92dfcc" : "#12665d";
  const line = dark ? "#9ba9bb" : palette["field-border"];
  const tokens = {
    bg: palette.canvas,
    fg: ink,
    line,
    muted: palette.muted,
    accent: ink,
    surface: dark ? "#183d3d" : "#e5f3f0",
    "surface-alt": palette.surface,
    border: dark ? "#445564" : "#cbdad9",
    radius: "12px",
  };
  // Under the app CSP the detached document's CSSOM omits inline styles.
  // Preserve Pele's original variable definitions verbatim for the image.
  const paletteStyle = Object.entries(tokens)
    .map(([key, value]) => `--pele-${key}:${value}`)
    .join(";");
  root.setAttribute(
    "style",
    `${root.getAttribute("style") ?? ""};${paletteStyle}`,
  );
  if (root.classList.contains("pele-flowchart")) {
    root.querySelector(".pele-edges")?.setAttribute("stroke-width", "1.25");
    for (const node of root.querySelectorAll(".pele-node, .pele-edge-label"))
      node.setAttribute("font-weight", "500");
    for (const rect of root.querySelectorAll(".ummka-decision rect"))
      attributes(rect, {
        fill: palette.canvas,
        stroke: ink,
        "stroke-dasharray": "4 3",
        "stroke-width": 1.25,
      });
    for (const label of root.querySelectorAll(".pele-edge-label rect")) {
      const value = (name: string) => Number(label.getAttribute(name));
      attributes(label, {
        x: value("x") - 5.5,
        width: value("width") + 11,
        y: value("y") - 2,
        height: value("height") + 4,
        rx: 14,
        fill: palette.canvas,
        stroke: dark ? "#6da997" : "#368777",
      });
    }
    for (const path of root.querySelectorAll(".pele-edge path.pele-marker"))
      openArrow(path, line);
  }
  return new XMLSerializer().serializeToString(root);
}
