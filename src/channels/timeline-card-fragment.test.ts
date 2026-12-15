import { expect, onTestFinished, test } from "vitest";
import {
  captureCardFragment,
  visibleCardPart,
} from "./timeline-card-fragment.ts";

test.each([
  ["p", "markdown-image"],
  ["li", "markdown-image"],
  ["p", "diagram"],
  ["li", "diagram"],
])("the %s after a pending %s anchors the reading line", (tag, kind) => {
  const pane = document.createElement("section");
  document.body.append(pane);
  onTestFinished(() => pane.remove());
  const row = document.createElement("article");
  pane.append(row);
  const blocks = `<${tag}><span data-${kind}="Chart"></span></${tag}><${tag}>Reading here</${tag}>`;
  row.innerHTML = `<div class="timeline-post-body"><div class="post-body-disclosure"><div class="published-post">${tag === "li" ? "<ul>" + blocks + "</ul>" : blocks}</div></div></div>`;
  const [graphic, paragraph] = row.querySelectorAll(tag);
  const frame = graphic.querySelector("span");
  if (!frame) throw Error("missing image");
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 165, 240);
  let height = 109;
  graphic.getBoundingClientRect = () => new DOMRect(0, -119, 165, height);
  frame.getBoundingClientRect = () => new DOMRect(0, -119, 165, 27);
  paragraph.getBoundingClientRect = () =>
    new DOMRect(0, -119 + height, 165, 26);
  const place = captureCardFragment(pane, row);
  height = kind === "diagram" ? 320 : 27;
  const anchor = visibleCardPart(pane, place);
  expect(anchor?.node).toBe(paragraph);
  expect(anchor?.offset).toBe(-10);
});
