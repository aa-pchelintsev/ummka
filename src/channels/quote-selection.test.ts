import { expect, test } from "vitest";
import { composerPostMentions } from "./composer-mentions.ts";
import { publishedPostDocument } from "./published-post-document.ts";
import { quoteMarkdown, quoteSelection } from "./quote-selection.ts";

function fragment(
  html: string,
  start?: [string, number],
  end?: [string, number],
) {
  const body = document.createElement("div");
  body.innerHTML = html;
  const range = document.createRange();
  range.selectNodeContents(body);
  function text(selector: string) {
    const node = body.querySelector(selector)?.firstChild;
    if (!node) throw Error("Missing range endpoint " + selector);
    return node;
  }
  if (start) range.setStart(text(start[0]), start[1]);
  if (end) range.setEnd(text(end[0]), end[1]);
  return quoteSelection(range, body);
}

test("clips a bold linked label without losing its destination or including neighbouring words", () => {
  expect(
    fragment(
      '<p>Before <a href="https://example.org/a(b)"><strong>release plan</strong></a> after</p>',
      ["strong", 8],
      ["strong", 12],
    ),
  ).toBe("> [**plan**](https://example.org/a\\(b\\))\n\n");
});
test("quotes logical lines, paragraphs, strikethrough, emphasis and inline code", () => {
  expect(
    fragment("<p><del>one</del><br><em>two</em></p><p><code>a_b</code></p>"),
  ).toBe("> ~~one~~\n> *two*\n>\n> `a_b`\n\n");
});
test("keeps the language and indentation of a fenced code block without its toolbar", () => {
  expect(
    fragment(
      '<div><pre><code class="language-ts"><span class="syntax-keyword">const</span> id = <span class="syntax-value">1</span>;\n  log(id);</code></pre><button class="post-code-copy">Copy</button></div>',
    ),
  ).toBe("> ```ts\n> const id = 1;\n>   log(id);\n> ```\n\n");
});
test("keeps the original ordinal for a partial selection and nested quote depth", () => {
  expect(
    fragment(
      '<ol start="4"><li value="4">four</li><li value="5">five</li></ol>',
      ["li:last-child", 1],
      ["li:last-child", 4],
    ),
  ).toMatch(/^> 5\. +ive\n\n$/u);
  expect(
    fragment("<blockquote><p><strong>nested</strong></p></blockquote>"),
  ).toBe("> > **nested**\n\n");
});
test("keeps column alignment and formats cell contents", () => {
  expect(
    fragment(
      '<table><thead><tr><th style="text-align:right">Status</th></tr></thead><tbody><tr><td><strong>Ready</strong></td></tr></tbody></table>',
    ),
  ).toBe("> | Status |\n> | ---: |\n> | **Ready** |\n\n");
});
test("ignores whitespace, controls and ranges across messages", () => {
  expect(fragment("<p>   </p>")).toBe("");
  expect(
    fragment(
      '<button class="post-code-copy">Copy</button>',
      ["button", 0],
      ["button", 4],
    ),
  ).toBe("");
  const range = document.createRange();
  range.selectNodeContents(document.body);
  expect(quoteSelection(range, document.createElement("div"))).toBe("");
});
test.each([true, false])(
  "retains a task item's checkbox when only its formatted label was selected (%s)",
  (checked) => {
    const markdown = fragment(
      '<ul><li class="post-task"><label><input type="checkbox" ' +
        (checked ? "checked" : "") +
        ">Ship <strong>beta</strong></label></li></ul>",
      ["strong", 0],
      ["strong", 4],
    );
    expect(markdown.replace(/- +/u, "- ")).toBe(
      "> - [" + (checked ? "x" : " ") + "] **beta**\n\n",
    );
  },
);
test("keeps the original columns when a range crosses from a later header into the next row", () => {
  expect(
    fragment(
      '<table><thead><tr><th>Name</th><th style="text-align:right">Status</th></tr></thead><tbody><tr><td>Alice</td><td>Ready</td></tr></tbody></table>',
      ["th:last-child", 0],
      ["td", 5],
    ),
  ).toBe("> |  | Status |\n> | --- | ---: |\n> | Alice |  |\n\n");
});
test("an indented sequence of backticks stays inside the quoted code block on re-render", () => {
  const text = "first\n  ```\nlast";
  const message = fragment(
    '<pre><code class="language-text">' + text + "</code></pre>",
  );
  expect(publishedPostDocument({ message })).toEqual([
    { kind: "quote", blocks: [{ kind: "codeBlock", language: "text", text }] },
  ]);
});
test("literal blocks keep their visible line breaks and Markdown punctuation on re-render", () => {
  const html =
    '<div class="post-literal">&lt;div&gt;First\n**Second**&lt;/div&gt;</div>';
  const message = fragment(html, [".post-literal", 5], [".post-literal", 21]);
  expect(message).toBe("> First\n> \\*\\*Second\\*\\*\n\n");
  expect(publishedPostDocument({ message })).toEqual([
    {
      kind: "quote",
      blocks: [
        {
          kind: "paragraph",
          children: [
            { kind: "text", text: "First" },
            { kind: "lineBreak" },
            { kind: "text", text: "**Second**" },
          ],
        },
      ],
    },
  ]);
});
test("literal indentation and repeated spaces survive the Markdown round trip", () => {
  const message = fragment(
    '<div class="post-literal">First\n    Second  item</div>',
  );
  expect(publishedPostDocument({ message })).toEqual([
    {
      kind: "quote",
      blocks: [
        {
          kind: "paragraph",
          children: [
            { kind: "text", text: "First" },
            { kind: "lineBreak" },
            { kind: "text", text: "    Second  item" },
          ],
        },
      ],
    },
  ]);
});
test.each([
  "1) Begin here",
  "1. Begin here",
  "1)",
  "~~~ tail",
  "\\~~~ tail",
  "~~pending~~",
  "---",
  "###",
  "+",
  "# Heading",
  "+ Item",
])("a clipped plain-text fragment stays a paragraph: %s", (text) => {
  const body = document.createElement("div");
  const source = document.createTextNode("Before " + text + " after");
  body.append(source);
  const range = document.createRange();
  range.setStart(source, 7);
  range.setEnd(source, 7 + text.length);
  const message = quoteSelection(range, body);
  expect(publishedPostDocument({ message })).toEqual([
    {
      kind: "quote",
      blocks: [{ kind: "paragraph", children: [{ kind: "text", text }] }],
    },
  ]);
});
test("visible pipes in a paragraph stay text even when the middle line looks like a table delimiter", () => {
  const message = fragment(
    "<p>Name | Status<br>:--- | ---:<br>Alice | Ready</p>",
  );
  const source = ["Name \\| Status", ":--- \\| ---:", "Alice \\| Ready"].join(
    "\n",
  );
  expect(publishedPostDocument({ message })).toEqual([
    { kind: "quote", blocks: publishedPostDocument({ message: source }) },
  ]);
  expect(publishedPostDocument({ message: source })[0].kind).toBe("paragraph");
});
test("text and code pipes in actual quoted table cells retain their column", () => {
  const message = fragment(
    "<table><thead><tr><th>Label</th><th>Value</th></tr></thead><tbody><tr><td>a|b</td><td><code>x|y</code></td></tr></tbody></table>",
  );
  expect(publishedPostDocument({ message })).toMatchObject([
    {
      kind: "quote",
      blocks: [
        {
          kind: "table",
          rows: [
            [[{ kind: "text", text: "a|b" }], [{ kind: "code", text: "x|y" }]],
          ],
        },
      ],
    },
  ]);
});
test("an otherwise blank fenced block keeps its language and spaces inside a larger quote", () => {
  const block =
    '<div class="post-code-desktop"><pre><code class="language-text">  </code></pre></div>';
  expect(fragment(block)).toBe("");
  const message = fragment("<p>Before</p>" + block + "<p>After</p>");
  expect(publishedPostDocument({ message })).toMatchObject([
    {
      kind: "quote",
      blocks: [
        { kind: "paragraph" },
        { kind: "codeBlock", language: "text", text: "  " },
        { kind: "paragraph" },
      ],
    },
  ]);
});
test.each([0, 2, 4])(
  "an inline code pipe after %i backslashes stays inside one table code span",
  (count) => {
    const text = "a" + "\\".repeat(count) + "|b";
    const message = fragment(
      "<table><thead><tr><th>Label</th></tr></thead><tbody><tr><td><code>" +
        text +
        "</code></td></tr></tbody></table>",
    );
    expect(publishedPostDocument({ message })).toMatchObject([
      {
        kind: "quote",
        blocks: [{ kind: "table", rows: [[[{ kind: "code", text }]]] }],
      },
    ]);
  },
);
test("clipping a heading keeps visible hashes that are now at its end", () => {
  const message = fragment(
    "<h2>Version ### confirmed</h2>",
    ["h2", 0],
    ["h2", 11],
  );
  expect(publishedPostDocument({ message })).toMatchObject([
    {
      kind: "quote",
      blocks: [
        {
          kind: "heading",
          level: 2,
          children: [{ kind: "text", text: "Version ###" }],
        },
      ],
    },
  ]);
});
test("plain text that looks like a mention stays literal through preview and send preparation", () => {
  const quote = fragment("<p>Refer to &#64;channel literally</p>");
  expect(publishedPostDocument({ message: quote })).toMatchObject([
    {
      kind: "quote",
      blocks: [
        {
          kind: "paragraph",
          children: [{ kind: "text", text: "Refer to @channel literally" }],
        },
      ],
    },
  ]);
  expect(quote).toBe("> Refer to &#64;channel literally\n\n");
  expect(composerPostMentions(quote + "Reply to @here").channel).toEqual([
    "@here",
  ]);
  const actual = fragment(
    '<p><span data-quote-source="@channel">@channel</span></p>',
  );
  expect(composerPostMentions(actual).channel).toEqual(["@channel"]);
  const clipped = fragment(
    '<p><span data-quote-source="@channels">@channels</span></p>',
    ["span", 0],
    ["span", 8],
  );
  expect(composerPostMentions(clipped).channel).toEqual([]);
});
test("stopping at the next task's label quotes only the task with selected text", () => {
  const html =
    '<ul><li class="post-task"><label><input type="checkbox" checked><strong>First task</strong></label></li><li class="post-task"><label><input type="checkbox" checked><em>Second task</em></label></li></ul>';
  const quote = fragment(html, ["strong", 0], ["em", 0]);
  expect(quote.replace(/- +/u, "- ")).toBe("> - [x] **First task**\n\n");
});

test.each([
  "Read www.example.org now",
  "Go to https://example.org now",
  "A :smile: B",
])("keeps literal autolinks and emoji as text when quoting %s", (text) => {
  const quote = fragment("<p>" + text + "</p>");
  expect(publishedPostDocument({ message: quote })).toMatchObject([
    {
      kind: "quote",
      blocks: [{ kind: "paragraph", children: [{ kind: "text", text }] }],
    },
  ]);
});

test("keeps a published emoji and whitespace-only inline code inside a selection", () => {
  const quote = fragment(
    '<p><span data-quote-source=":party:"><img alt=":party:"></span> before <code>  </code> after</p>',
  );
  expect(publishedPostDocument({ message: quote })).toMatchObject([
    {
      kind: "quote",
      blocks: [
        {
          kind: "paragraph",
          children: [
            { kind: "emoji", name: "party" },
            { kind: "text", text: " before " },
            { kind: "code", text: "  " },
            { kind: "text", text: " after" },
          ],
        },
      ],
    },
  ]);
  expect(fragment("<p><code>  </code></p>")).toBe("");
});

test.each([1, 2, 4])(
  "preserves %i blank lines before the closing code fence",
  (count) => {
    const block = "first" + "\n".repeat(count + 1);
    const source = "One\n\n```text\n" + block + "```\n\nTwo";
    const message = fragment(
      "<p>One</p><pre><code class='language-text'>" +
        block +
        "</code></pre><p>Two</p>",
    );
    expect(publishedPostDocument({ message })).toEqual([
      { kind: "quote", blocks: publishedPostDocument({ message: source }) },
    ]);
  },
);

test.each([2, 3, 5])(
  "preserves %i adjacent breaks in the same paragraph",
  (count) => {
    const message = fragment("<p>Before" + "<br>".repeat(count) + "After</p>");
    const source = "Before" + "&#10;".repeat(count) + "After";
    expect(publishedPostDocument({ message })).toEqual([
      { kind: "quote", blocks: publishedPostDocument({ message: source }) },
    ]);
  },
);

test.each([
  ["## First&#10;Second", "<h2>First<br>Second</h2>"],
  [
    "| Label |\n| --- |\n| A&#10;B |",
    "<table><thead><tr><th>Label</th></tr></thead><tbody><tr><td>A<br>B</td></tr></tbody></table>",
  ],
])(
  "keeps a visible break inside the same Markdown structure: %s",
  (source, html) => {
    expect(publishedPostDocument({ message: fragment(html) })).toEqual([
      { kind: "quote", blocks: publishedPostDocument({ message: source }) },
    ]);
  },
);
test("omits a touched endpoint row with no selected cell content", () => {
  const html =
    '<table><thead><tr><th>Label</th></tr></thead><tbody><tr><td id="first">First row</td></tr><tr><td id="second">Second row</td></tr></tbody></table>';
  const message = fragment(html, ["#first", 2], ["#second", 0]);
  expect(message).toBe("> |  |\n> | --- |\n> | rst row |\n\n");
});

test("quotes every source line, preserving authored Markdown and trailing blank lines", () => {
  expect(quoteMarkdown("__важно__\r\n\r\n> вложенная\n    код\n")).toBe(
    "> __важно__\n>\n> > вложенная\n>     код\n>\n\n",
  );
});
