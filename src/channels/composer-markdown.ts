import TurndownService from "turndown";
import { publishedLinkTarget } from "./published-link-target.ts";

export function composerMarkdown(options: TurndownService.Options = {}) {
  // Use the same inline Markdown converter as Mattermost Web inside the expanded table grid.
  const format = new TurndownService({
    ...options,
    emDelimiter: "*",
    preformattedCode: true,
  }).addRule("published-link", {
    filter: "a",
    replacement(content, element) {
      const href = element.getAttribute("href")?.trim();
      if (!href || !publishedLinkTarget(href.replaceAll("&", "&amp;")))
        return content;
      const title = element.getAttribute("title");
      const suffix = title
        ? ' "' + title.replace(/([\\"])/gu, "\\$1") + '"'
        : "";
      return `[${content}](${markdownDestination(href)}${suffix})`;
    },
  });

  // Published posts accept both ordered-list delimiters and GFM strikethrough.
  const escapeText = format.escape.bind(format);
  format.escape = (value) =>
    escapeText(
      value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;"),
    )
      // Turndown already escapes the first tilde of a leading fence.
      .replace(/^\\(?=~~~)/u, "")
      .replaceAll("~", "\\~")
      .replaceAll("|", "\\|")
      .replace(/^([ \t]*\d+)([.)])(?=\s|$)/u, "$1\\$2")
      .replace(/^([ \t]*)(\+|#{1,6})(?=\s|$)/u, "$1\\$2");

  return format;
}
const cellFormat = composerMarkdown();
// The table grammar consumes one backslash before a literal pipe. Inside code,
// an odd run of backslashes cannot be represented directly before that pipe.
function separateCodePipes(cell: HTMLTableCellElement) {
  for (const code of cell.querySelectorAll("code")) {
    const text = code.textContent ?? "";
    const parts: string[] = [];
    let start = 0;
    for (const match of text.matchAll(/(\\+)\|/gu)) {
      if (match[1].length % 2 === 0) continue;
      const pipe = match.index + match[1].length;
      parts.push(text.slice(start, pipe));
      start = pipe + 1;
    }
    if (!parts.length) continue;
    parts.push(text.slice(start));
    const nodes: Node[] = [];
    for (const [index, part] of parts.entries()) {
      if (index) nodes.push(document.createTextNode("|"));
      if (part) {
        const span = document.createElement("code");
        span.textContent = part;
        nodes.push(span);
      }
    }
    code.replaceWith(...nodes);
  }
}

export function markdownTable(
  table: HTMLTableElement,
  format = cellFormat,
  preserveAlignment = false,
) {
  const rows: string[][] = Array.from(table.rows, () => []);
  // HTML spans reserve slots on subsequent rows. Markdown has one cell per slot.
  for (const [y, row] of Array.from(table.rows).entries()) {
    let x = 0;
    for (const cell of row.cells) {
      while (rows[y][x] !== undefined) x++;
      const leftInGroup =
        (row.parentElement as HTMLTableSectionElement).rows.length -
        row.sectionRowIndex;
      const height = Math.min(cell.rowSpan || leftInGroup, leftInGroup);
      for (let dy = 0; dy < height && y + dy < rows.length; dy++) {
        for (let dx = 0; dx < cell.colSpan; dx++) rows[y + dy][x + dx] = "";
      }
      separateCodePipes(cell);
      rows[y][x] = format
        .turndown(cell)
        .replace(/\s*\n\s*/gu, " ")
        // Text pipes are already escaped. Code spans and link destinations
        // still need an odd number of backslashes before a table delimiter.
        .replace(/(\\*)\|/gu, (match, slashes: string) =>
          slashes.length % 2 ? match : slashes + "\\|",
        );
      x += cell.colSpan;
    }
  }
  if (!rows.length) return;
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (!columns) return;
  if (!table.rows[0].querySelector("th")) rows.unshift([]);
  const align: Record<string, string> = {
    left: ":---",
    right: "---:",
    center: ":---:",
  };
  rows.splice(
    1,
    0,
    Array.from(
      { length: columns },
      (_, i) =>
        (preserveAlignment &&
          align[table.rows[0].cells[i]?.style.textAlign ?? ""]) ||
        "---",
    ),
  );
  const lines = rows.map((row) => {
    const cells = Array.from(
      { length: columns },
      (_, index) => row[index] ?? "",
    );
    return `| ${cells.join(" | ")} |`;
  });
  return lines.join("\n");
}

export function fencedMarkdown(
  text: string,
  language = "",
  input: "clipboard" | "post" = "clipboard",
) {
  const tilde = language.includes("`");
  const marker = tilde ? "~" : "`";
  const runs = text.match(tilde ? /~+/gu : /`+/gu) ?? [];
  const fence = marker.repeat(
    runs.reduce((length, run) => Math.max(length, run.length + 1), 3),
  );
  const info = language.startsWith(marker) ? " " + language : language;
  // Empty blocks already end on a fresh line. The post lexer also retains
  // the separator after blank lines inside an authored fence.
  const separator =
    input === "post" && (!text || text.endsWith("\n")) ? "" : "\n";
  return fence + info + "\n" + text + separator + fence;
}

export function markdownDestination(url: string) {
  // Backslashes quote Markdown delimiters without changing the address a server receives.
  return url
    .replaceAll("&", "&amp;")
    .replace(/[()\\<>]/gu, "\\$&")
    .replace(/\s/gu, encodeURIComponent);
}
