import {
  composerMarkdown,
  fencedMarkdown,
  markdownTable,
} from "./composer-markdown.ts";
import { textEmoticons } from "./post-emoticons.ts";

const format = composerMarkdown({
  bulletListMarker: "-",
  br: "",
  // Turndown considers whitespace-only code and its containing elements blank.
  blankReplacement(content, node) {
    if (node.tagName === "PRE") return preMarkdown(node);
    if (node.tagName === "CODE" && content) return "`" + content + "`";
    if (content.trim()) return content;
    return "isBlock" in node && node.isBlock ? "\n\n" : "";
  },
});

// Keep ordinary text literal when its new neighbours could activate inline syntax.
const escapeText = format.escape.bind(format);
format.escape = (value) => {
  let markdown = "";
  let offset = 0;
  for (const { start, end } of textEmoticons(value, "", "", () => "convert")) {
    const aliasStart = value[start] === "\\" ? start + 1 : start;
    markdown += escapeText(value.slice(offset, aliasStart));
    markdown += `&#${value.charCodeAt(aliasStart)};`;
    markdown += escapeText(value.slice(aliasStart + 1, end));
    offset = end;
  }
  return (markdown + escapeText(value.slice(offset)))
    .replaceAll("@", "&#64;")
    .replaceAll("$", "&#36;")
    .replace(/:(?=[\p{L}\d_%/+\\-])/gu, "&#58;")
    .replace(/(www\d{0,3})\./giu, "$1&#46;")
    .replace(/\.(?=\p{L}{2,4}\/)/gu, "&#46;");
};

function preMarkdown(pre: HTMLElement): string {
  if (pre.classList.contains("post-literal")) {
    const lines = (pre.textContent ?? "")
      .split("\n")
      .map((line) =>
        format
          .escape(line)
          .replace(/^[ \t]+|[ \t]+$/gu, (spaces) =>
            spaces.replaceAll(" ", "&#32;").replaceAll("\t", "&#9;"),
          ),
      );
    return "\n\n" + lines.join("\n") + "\n\n";
  }
  const code = pre.querySelector("code");
  const language =
    code?.dataset.fenceInfo ?? code?.className.replace(/^language-/u, "");
  // The parser retains the closing newline after a blank code line. The fence supplies it.
  const text = (pre.textContent ?? "").replace(/\n$/u, "");
  return "\n\n" + fencedMarkdown(text, language) + "\n\n";
}

format
  .addRule("published-inline-source", {
    filter: (node) => node.hasAttribute("data-quote-source"),
    replacement: (_, node) => node.dataset.quoteSource ?? "",
  })
  .addRule("published-break", {
    filter: "br",
    replacement: (_, node) => {
      // These Markdown structures must stay on a single physical line.
      if (node.closest("h1,h2,h3,h4,h5,h6,td,th")) return "&#10;";
      return node.previousSibling?.nodeName === "BR" ? "\\\n" : "\n";
    },
  })
  .addRule("published-heading", {
    filter: ["h1", "h2", "h3", "h4", "h5", "h6"],
    replacement(content, heading) {
      // A trailing word of hashes becomes a closing ATX marker after clipping.
      const text = content.replace(/(^|[ \t])(#+)([ \t]*)$/u, "$1\\$2$3");
      return (
        "\n\n" + "#".repeat(Number(heading.tagName[1])) + " " + text + "\n\n"
      );
    },
  })
  .addRule("published-code-block", {
    filter: "pre",
    replacement: (_, pre) => preMarkdown(pre),
  })
  .addRule("strike", {
    filter: "del",
    replacement: (content) => "~~" + content + "~~",
  })
  .addRule("inline-emoji", {
    filter: "img",
    replacement: (_, img) => img.getAttribute("alt") ?? "",
  })
  .addRule("task", {
    filter: "input",
    replacement: (_, input) =>
      (input as HTMLInputElement).checked ? "[x] " : "[ ] ",
  })
  .addRule("table", {
    filter: "table",
    replacement: (_, table) =>
      "\n\n" +
      (markdownTable(table as HTMLTableElement, format, true) ?? "") +
      "\n\n",
  });

const controls =
  ".post-code-copy,.post-code-preview,.post-table-preview,.published-card-image-retry,[data-image-status]";
export function elementAt(node: Node | null) {
  return node instanceof Element ? node : node?.parentElement;
}

const taskCheckbox =
  ":scope > label > input, :scope > p:first-child > label > input";

// Keep structural cells and task markers even when the selection starts inside
// later text. Empty cells carry their source column and alignment, never its text.
function clippedNode(node: Node, range: Range): Node {
  if (node instanceof Text) {
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    return document.createTextNode(node.data.slice(start, end));
  }
  // A partial KaTeX DOM selection cannot be converted back to partial TeX.
  if (node instanceof HTMLElement && node.hasAttribute("data-formula")) {
    const formula = node.cloneNode(false);
    // Keep delimiters in the selection clone so Turndown never moves
    // whitespace outside an atomic formula or discards a blank fence.
    formula.textContent = node.dataset.quoteSource?.trim() ?? "";
    return formula;
  }
  if (
    node instanceof HTMLElement &&
    node.dataset.markdownImage !== undefined &&
    node.dataset.state !== "failed"
  )
    return document.createTextNode(node.dataset.markdownImage);
  const copy = node.cloneNode(false);
  for (const child of node.childNodes) {
    if (range.intersectsNode(child))
      copy.appendChild(clippedNode(child, range));
    else if (
      node instanceof HTMLTableRowElement &&
      child instanceof HTMLTableCellElement
    )
      copy.appendChild(child.cloneNode(false));
  }
  if (
    copy instanceof HTMLElement &&
    copy.hasAttribute("data-quote-source") &&
    (!copy.hasChildNodes() || copy.textContent !== node.textContent)
  )
    copy.removeAttribute("data-quote-source");
  const marker =
    node instanceof HTMLLIElement
      ? node.querySelector<HTMLInputElement>(taskCheckbox)
      : null;
  // At offset zero a range can touch a row or task without selecting its content.
  if (
    copy instanceof HTMLElement &&
    (node instanceof HTMLTableRowElement || marker) &&
    (node.contains(range.endContainer) ||
      node.contains(range.startContainer)) &&
    !copy.textContent?.trim() &&
    !copy.querySelector(
      'img[alt]:not([alt=""]), pre, hr, table, br, code:not(:empty)',
    )
  )
    return document.createDocumentFragment();
  if (
    marker &&
    copy instanceof HTMLLIElement &&
    !copy.querySelector(taskCheckbox)
  ) {
    const first = copy.firstElementChild;
    (first?.matches("p, label") ? first : copy).prepend(marker.cloneNode());
  }
  return copy;
}

export function quoteSelection(range: Range, body: HTMLElement) {
  if (
    !body.contains(range.commonAncestorContainer) ||
    [range.startContainer, range.endContainer].some((node) =>
      elementAt(node)?.closest(controls),
    )
  )
    return "";
  const root = document.createElement("div");
  root.appendChild(clippedNode(body, range));
  for (const control of root.querySelectorAll(controls)) {
    const formula = control.querySelector(
      ".post-formula-preview > [data-formula]",
    );
    if (formula) control.replaceWith(formula);
    else control.remove();
  }
  // Preserve the whitespace of pre-wrapped literal HTML through Turndown's
  // DOM normalization. The rule above escapes it as ordinary Markdown text.
  for (const literal of root.querySelectorAll(".post-literal")) {
    const pre = document.createElement("pre");
    pre.className = "post-literal";
    pre.textContent = literal.textContent;
    literal.replaceWith(pre);
  }
  for (const list of root.querySelectorAll("ol")) {
    const value = list.firstElementChild?.getAttribute("value");
    if (value) list.setAttribute("start", value);
  }
  if (
    !root.textContent?.trim() &&
    !root.querySelector('img[alt]:not([alt=""])')
  )
    return "";
  const markdown = format.turndown(root);
  return markdown ? quoteMarkdown(markdown) : "";
}

export function quoteMarkdown(markdown: string) {
  return (
    markdown
      .split(/\r\n?|\n/u)
      .map((line) => (line ? "> " + line : ">"))
      .join("\n") + "\n\n"
  );
}
