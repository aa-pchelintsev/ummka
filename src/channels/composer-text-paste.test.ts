import type { Tokens } from "marked";
import { expect, test } from "vitest";
import { hasComposerImagePaste } from "../build-platform.ts";
import {
  composerTextHistory,
  rememberComposerText,
} from "../mattermost/composer-text-history.ts";
import { lexPostMarkdown } from "../mattermost/post-markdown-lexer.ts";
import { formatComposerSelection } from "./composer-format.ts";
import { composerPasteText } from "./composer-text-paste.ts";

import {
  type PublishedInline,
  publishedPostDocument,
} from "./published-post-document.ts";

function clipboard(text: string, html = "", files = []) {
  return {
    files: files as unknown as FileList,
    getData: (type: string) => (type === "text/plain" ? text : html),
  };
}
test("a pasted URL replaces a label while pasting inside the URL slot remains ordinary text", () => {
  const data = clipboard("https://example.org/a(b)");
  expect(composerPasteText(data, "See [x] now", 4, 7)).toBe(
    "[\\[x\\]](https://example.org/a\\(b\\))",
  );
  expect(composerPasteText(data, "[label](https://)", 8, 16)).toBe(
    "https://example.org/a\\(b\\)",
  );
  expect(composerPasteText(data, "label", 2, 2)).toBeUndefined();
  expect(
    composerPasteText(clipboard("https://"), "label", 0, 5),
  ).toBeUndefined();
});
test("HTML tables preserve data rows, escape cell delimiters and fit between surrounding lines", () => {
  const data = clipboard(
    "a\tb",
    "<style>ignored</style><table><tr><td>a|b</td><td>c</td></tr><tr><td>d</td></tr></table>",
  );
  expect(composerPasteText(data, "ab", 1, 1)).toBe(
    "\n\n|  |  |\n| --- | --- |\n| a\\|b | c |\n| d |  |\n\n",
  );
  for (const prefix of ["Intro", "Intro\n", "Intro\n\n"]) {
    const inserted = composerPasteText(
      data,
      prefix,
      prefix.length,
      prefix.length,
    );
    expect(lexPostMarkdown(prefix + inserted).map((t) => t.type)).toContain(
      "table",
    );
  }
  expect(
    composerPasteText(
      clipboard("h", "<table><tr><th>H</th></tr><tr><td>💬</td></tr></table>"),
      "",
      0,
      0,
    ),
  ).toBe("| H |\n| --- |\n| 💬 |");
});

test("heading formatting toggles the touched lines including a partially selected line", () => {
  for (const [left, right] of [
    [0, 3],
    [2, 2],
  ]) {
    expect(
      formatComposerSelection(
        "heading",
        "### Release",
        [left, right, "none"],
        "",
      ).text,
    ).toBe("Release");
  }
  const first = formatComposerSelection(
    "heading",
    "one\ntwo\nkeep",
    [1, 7, "backward"],
    "",
  );
  expect(first.text).toBe("### one\n### two\nkeep");
  expect(
    formatComposerSelection("heading", first.text, first.selection, "").text,
  ).toBe("one\ntwo\nkeep");
});

test("sent text history belongs to one account and is limited to 100 confirmed messages", () => {
  const account = {};
  for (let i = 0; i < 103; i++)
    rememberComposerText(account, String(i), String(i));
  rememberComposerText(account, " ", "empty");
  rememberComposerText(account, "duplicate", "102");
  expect(composerTextHistory(account)).toHaveLength(100);
  expect(composerTextHistory(account)?.[0]).toBe("3");
  expect(composerTextHistory({})).toBeUndefined();
});

test("pasted merged cells keep their coordinates and a following table starts separately", () => {
  const html =
    "<table><tr><th>A</th><th>B</th><th>C</th></tr><tr><td rowspan='2' colspan='2'>AB</td><td>C1</td></tr><tr><td>C2</td></tr></table>";
  const suffix = "| Later | Table |\n| --- | --- |\n| X | Y |";
  const result = composerPasteText(clipboard("", html), suffix, 0, 0);
  expect(result).toContain("| AB |  | C1 |\n|  |  | C2 |");
  expect(
    lexPostMarkdown(result + suffix).filter((t) => t.type === "table"),
  ).toHaveLength(2);
});
test("applying and removing a heading preserves a partial selection", () => {
  const marked = formatComposerSelection(
    "heading",
    "Release on Friday",
    [0, 7, "backward"],
    "",
  );
  expect(marked.selection).toEqual([4, 11, "backward"]);
  expect(
    formatComposerSelection("heading", marked.text, marked.selection, "")
      .selection,
  ).toEqual([0, 7, "backward"]);
});

test("a link title survives a URL replacement and indented clipboard cells preserve word boundaries", () => {
  const text = '[Docs](https://old.example/path "Docs")';
  expect(
    composerPasteText(
      clipboard("https://example.org"),
      text,
      7,
      text.indexOf(" "),
    ),
  ).toBeUndefined();
  for (const indent of ["    ", "\t"]) {
    const insert = composerPasteText(
      clipboard(
        "",
        "<table><tr><th>Label</th><th>Value</th></tr><tr><td>North<br>America</td><td>USD</td></tr></table>",
      ),
      indent,
      indent.length,
      indent.length,
    );
    expect(insert).toContain("| North America | USD |");
    expect(
      lexPostMarkdown(indent + insert).some((token) => token.type === "table"),
    ).toBe(true);
  }
});

test("replace the destination in titled and angle-delimited Markdown links", () => {
  for (const original of [
    String.raw`[Docs](https://old.example/path "The \"official\" docs")`,
    '[Docs](<https://old.example/path> "Docs")',
  ]) {
    const old = "https://old.example/path";
    const start = original.indexOf(old);
    const url = "https://example.org";
    const inserted =
      composerPasteText(clipboard(url), original, start, start + old.length) ??
      url;
    const result =
      original.slice(0, start) + inserted + original.slice(start + old.length);
    const [paragraph] = lexPostMarkdown(result);
    expect(paragraph).toMatchObject({
      type: "paragraph",
      tokens: [{ type: "link", text: "Docs", href: url }],
    });
  }
});

test("copied GitHub source uses the exact plain-text body and a fence long enough for it", () => {
  const code = "if (ok) {\n    write('```');\n}";
  const html =
    '<table class="highlight js-file-line-container"><tr><td>12</td><td>other text</td></tr></table>';
  expect(composerPasteText(clipboard("code\n", html), "", 0, 0)).toBe(
    "```\ncode\n\n```",
  );
  expect(composerPasteText(clipboard(code, html), "ab", 1, 1)).toBe(
    "\n````\n" + code + "\n````\n",
  );
});

test("link delimiters stay inside a replaced destination and table links survive publication", () => {
  const url = "https://example.org/a)b";
  const draft = '[Docs](old "Reference")';
  const insert = composerPasteText(clipboard(url), draft, 7, 10);
  if (!insert) throw Error("No replacement URL");
  expect(lexPostMarkdown(draft.replace("old", insert))[0]).toMatchObject({
    tokens: [
      { type: "link", title: "Reference", href: "https://example.org/a)b" },
    ],
  });
  const table = composerPasteText(
    clipboard(
      "",
      '<table><tr><th>Report</th></tr><tr><td><a href="https://example.org/1">Quarterly</a></td></tr></table>',
    ),
    "",
    0,
    0,
  );
  if (!table) throw Error("No Markdown table");
  expect(lexPostMarkdown(table)[0]).toMatchObject({
    type: "table",
    rows: [
      [
        {
          tokens: [
            { type: "link", text: "Quarterly", href: "https://example.org/1" },
          ],
        },
      ],
    ],
  });
});

test("an explicit header span stops at tbody and email links use the published target rules", () => {
  const html =
    '<table><thead><tr><th rowspan="9">Forecast</th><th>Q1</th></tr></thead><tbody><tr><td>April</td><td><a href="mailto:sales@example.org">Contact sales</a></td></tr></tbody></table>';
  const grid = composerPasteText(clipboard("", html), "", 0, 0);
  if (!grid) throw Error("No table");
  expect(lexPostMarkdown(grid)[0]).toMatchObject({
    type: "table",
    rows: [
      [
        { text: "April" },
        {
          tokens: [
            {
              type: "link",
              text: "Contact sales",
              href: "mailto:sales@example.org",
            },
          ],
        },
      ],
    ],
  });
});

test("pasted plain Markdown syntax and rich text stay distinct in a published table", () => {
  const grid = composerPasteText(
    clipboard(
      "",
      "<table><tr><th>Left</th><th>Right</th></tr><tr><td>**draft**</td><td><strong>Approved</strong></td></tr></table>",
    ),
    "",
    0,
    0,
  );
  if (!grid) throw Error("No converted table");
  const [table] = lexPostMarkdown(grid);
  if (table?.type !== "table") throw Error("No published table");
  const [left, right] = (table as Tokens.Table).rows[0];
  expect(left.tokens.some((token) => token.type === "strong")).toBe(false);
  expect(
    left.tokens.map((token) => ("text" in token ? token.text : "")).join(""),
  ).toBe("**draft**");
  expect(right.tokens).toMatchObject([{ type: "strong", text: "Approved" }]);
});

test("literal strike markers and backslash-pipes survive the published table grammar", () => {
  const grid = composerPasteText(
    clipboard(
      "",
      String.raw`<table><tr><th>Label</th><th>Value</th></tr><tr><td>~~draft~~</td><td>ok</td></tr><tr><td><code>a\|b</code></td><td>12</td></tr></table>`,
    ),
    "",
    0,
    0,
  );
  if (!grid) throw Error("No converted table");
  const [table] = lexPostMarkdown(grid);
  if (table?.type !== "table") throw Error("No published table");
  const [strike, code] = (table as Tokens.Table).rows;
  expect(strike[0].tokens.some((token) => token.type === "del")).toBe(false);
  const visible = (cell: Tokens.TableCell) =>
    cell.tokens.map((token) => ("text" in token ? token.text : "")).join("");
  expect(strike.map(visible)).toEqual(["~~draft~~", "ok"]);
  expect(code.map(visible)).toEqual([String.raw`a\|b`, "12"]);
});

test("a loose destination delimiter or an escaped label cannot take ownership of the selection", () => {
  for (const draft of [
    "Notes ](draft)",
    String.raw`\[label](draft)`,
    "`[label](draft)`",
  ]) {
    const start = draft.indexOf("draft");
    expect(
      composerPasteText(
        clipboard("https://example.org"),
        draft,
        start,
        start + 5,
      ),
    ).toBe("[draft](https://example.org)");
  }
});

test("literal HTML entities in pasted URLs retain their exact published destinations", () => {
  const url = "https://example.org/a&copy;b?x=a&y=b";
  const link = { kind: "linkLabel", target: { kind: "web", href: url } };
  for (const [draft, label] of [
    ["Quarterly", "Quarterly"],
    ['[Report](<old> "title")', "old"],
  ]) {
    const i = draft.indexOf(label);
    const insert = composerPasteText(
      clipboard(url),
      draft,
      i,
      i + label.length,
    );
    if (!insert) throw Error("No replacement");
    expect(
      publishedPostDocument({
        message: draft.slice(0, i) + insert + draft.slice(i + label.length),
      }),
    ).toMatchObject([{ kind: "paragraph", children: [link] }]);
  }
  const message = composerPasteText(
    clipboard(
      "",
      '<table><tr><th>Report</th></tr><tr><td><a href="https://example.org/a&amp;copy;b?x=a&amp;y=b">Quarterly</a></td></tr></table>',
    ),
    "",
    0,
    0,
  );
  if (!message) throw Error("No table");
  expect(publishedPostDocument({ message })).toMatchObject([
    { kind: "table", rows: [[[link]]] },
  ]);
});

test("a literal entity in a spreadsheet cell is decoded exactly once", () => {
  const message = composerPasteText(
    clipboard(
      "",
      "<table><tr><th>Label</th><th>Other</th></tr><tr><td>A &amp;copy; B &amp;amp; C</td><td>12</td></tr></table>",
    ),
    "",
    0,
    0,
  );
  if (!message) throw Error("No converted table");
  expect(publishedPostDocument({ message })).toMatchObject([
    {
      kind: "table",
      rows: [
        [
          [{ kind: "text", text: "A &copy; B &amp; C" }],
          [{ kind: "text", text: "12" }],
        ],
      ],
    },
  ]);
});

test("preformatted spacing and literal angle brackets survive table publication", () => {
  const values = [
    String.raw`a\|  b`,
    "<user@example.org>",
    "<https://example.org>",
  ];
  const cells = [
    String.raw`<code style="white-space: pre">a\|  b</code>`,
    "&lt;user@example.org&gt;",
    "&lt;https://example.org&gt;",
  ];
  const html =
    "<table><tr><th>Label</th><th>Count</th></tr>" +
    cells.map((cell) => `<tr><td>${cell}</td><td>12</td></tr>`).join("") +
    "</table>";
  const message = composerPasteText(clipboard("", html), "", 0, 0);
  if (!message) throw Error("No converted table");
  const [table] = publishedPostDocument({ message });
  if (table.kind !== "table") throw Error("No published table");
  function visible(nodes: PublishedInline[]): string {
    return nodes
      .map((node) =>
        "text" in node
          ? node.text
          : "children" in node
            ? visible(node.children)
            : "\n",
      )
      .join("");
  }
  expect(table.rows.map((row) => row.map(visible))).toEqual(
    values.map((value) => [value, "12"]),
  );
});

test("files accompanied by a URL keep the target platform's normal paste path", () => {
  const data = {
    getData: (type: string) =>
      type === "text/plain" ? "https://example.org" : "",
    files: [
      new File(["x"], "image.png", { type: "image/png" }),
    ] as unknown as FileList,
  };
  expect(composerPasteText(data, "label", 0, 5)).toBe(
    hasComposerImagePaste ? "[label](https://example.org)" : undefined,
  );
});
