import { afterEach, expect, test, vi } from "vitest";
import * as markdown from "../mattermost/post-markdown-lexer.ts";
import { composerPostMentions } from "./composer-mentions.ts";
import {
  publishedHeadingDocument,
  publishedPostDocument,
} from "./published-post-document.ts";

const text = (value: string) => ({ kind: "text", text: value });
const paragraph = (...children: unknown[]) => ({ kind: "paragraph", children });
const doc = (message: string) => publishedPostDocument({ message });
afterEach(() => vi.restoreAllMocks());

test("recognizes authored text emoticons separately from emoji shortcodes", () => {
  expect(doc(`"! :)!" :d x-D &lt;3 :&#39;( :tada:`)).toEqual([
    paragraph(
      text('"! '),
      {
        kind: "emoji",
        name: "slightly_smiling_face",
        text: ":)",
        emoticon: true,
      },
      text('!" '),
      { kind: "emoji", name: "smile", text: ":d", emoticon: true },
      { kind: "text", text: " " },
      {
        kind: "emoji",
        name: "stuck_out_tongue_closed_eyes",
        text: "x-D",
        emoticon: true,
      },
      text(" "),
      { kind: "emoji", name: "heart", text: "<3", emoticon: true },
      text(" "),
      { kind: "emoji", name: "cry", text: ":'(", emoticon: true },
      text(" "),
      { kind: "emoji", name: "tada", text: ":tada:" },
    ),
  ]);
});

test("keeps adjacent words, escaped smilies, code and link destinations literal", () => {
  expect(
    doc(
      "x:) :)x \\:) \\x-d `:)` [log](<https://example.test/a/:)>)\n\n```\n:D\n```",
    ),
  ).toEqual([
    paragraph(
      text("x:) :)x "),
      {
        kind: "emoji",
        name: "slightly_smiling_face",
        text: ":)",
        emoticon: true,
        quoteSource: "\\:)",
      },
      text(" "),
      {
        kind: "emoji",
        name: "stuck_out_tongue_closed_eyes",
        text: "\\x-d",
        emoticon: true,
      },
      text(" "),
      { kind: "code", text: ":)" },
      text(" "),
      {
        kind: "linkLabel",
        target: { kind: "web", href: "https://example.test/a/:)" },
        showAddress: true,
        children: [text("log")],
      },
    ),
    { kind: "codeBlock", language: null, text: ":D" },
  ]);
});

test("uses visible Markdown boundaries and the WebApp emoticon order", () => {
  expect(doc("x-d\\_test :D<3 word<3 folder\\x-d<3 :)\\!")).toEqual([
    paragraph(
      text("x-d_test "),
      { kind: "emoji", name: "smile", text: ":D", emoticon: true },
      { kind: "emoji", name: "heart", text: "<3", emoticon: true },
      text(" word<3 folder"),
      {
        kind: "emoji",
        name: "stuck_out_tongue_closed_eyes",
        text: "\\x-d",
        emoticon: true,
      },
      text("<3 "),
      {
        kind: "emoji",
        name: "slightly_smiling_face",
        text: ":)",
        emoticon: true,
      },
      text("!"),
    ),
  ]);
});

test("encoded line breaks split emoticons like physical breaks", () => {
  const expected = doc("Ready :)\nDone :D");
  expect(expected).toEqual([
    paragraph(
      text("Ready "),
      {
        kind: "emoji",
        name: "slightly_smiling_face",
        text: ":)",
        emoticon: true,
      },
      { kind: "lineBreak" },
      text("Done "),
      { kind: "emoji", name: "smile", text: ":D", emoticon: true },
    ),
  ]);
  for (const separator of ["&#10;", "&#x0A;", "&NewLine;"])
    expect(doc(`Ready :)${separator}Done :D`)).toEqual(expected);
});

test("only recognizes the supported spelling of an entity emoticon", () => {
  expect(doc("&lT;3 &lT;/3 &lt;3 &lt;/3")).toEqual([
    paragraph(
      text("&lT;3 &lT;/3 "),
      { kind: "emoji", name: "heart", text: "<3", emoticon: true },
      text(" "),
      { kind: "emoji", name: "broken_heart", text: "</3", emoticon: true },
    ),
  ]);
});

test("full-width punctuation delimits heading URLs without cutting balanced groups", () => {
  const grouped = "https://example.test/area((甲，乙))";
  const other = "https://example.test/next";
  expect(publishedHeadingDocument(`${grouped}。${other}！`)).toEqual([
    {
      kind: "linkLabel",
      target: { kind: "web", href: new URL(grouped).href },
      children: [text(grouped)],
    },
    text("。"),
    {
      kind: "linkLabel",
      target: { kind: "web", href: other },
      children: [text(other)],
    },
    text("！"),
  ]);
});

test("uses the published display string, including empty, without touching its edit source", () => {
  for (const message of ["", "Shown 🐻‍❄️"]) {
    const post = Object.freeze({
      message,
      get messageSource(): string {
        throw Error("The edit source is private to editing");
      },
    });
    expect(publishedPostDocument(post)).toEqual(
      message ? [paragraph(text(message))] : [],
    );
  }
});

test("combines escaped Markdown and character references as text, preserving code and explicit and soft lines", () => {
  expect(
    doc(
      "\\*é\\* &amp; &copy; &#x1F43B;\nsecond  \r\nthird\\\n`&lt;code&gt;`\n\n~~old~~ and **_new_**",
    ),
  ).toEqual([
    paragraph(
      text("*é* & © 🐻"),
      { kind: "lineBreak" },
      text("second"),
      { kind: "lineBreak" },
      text("third"),
      { kind: "lineBreak" },
      { kind: "code", text: "&lt;code&gt;" },
    ),
    paragraph({ kind: "strike", children: [text("old")] }, text(" and "), {
      kind: "strong",
      children: [{ kind: "emphasis", children: [text("new")] }],
    }),
  ]);
});

test("preserves block hierarchy, list numbering, tasks and the distinct code blocks", () => {
  const source =
    "#### Header\n\n> 3. one\n>    - [x] done\n>    - [ ] next\n> 4. two\n\n---\n\n~~~ts info\nA < B && C\n~~~\n\n    &amp; indented";
  expect(doc(source)).toEqual([
    { kind: "heading", level: 4, children: [text("Header")] },
    {
      kind: "quote",
      blocks: [
        {
          kind: "list",
          start: 3,
          loose: false,
          items: [
            {
              taskMarker: null,
              blocks: [
                paragraph(text("one")),
                {
                  kind: "list",
                  start: null,
                  loose: false,
                  items: [
                    { taskMarker: "[x]", blocks: [paragraph(text("done"))] },
                    { taskMarker: "[ ]", blocks: [paragraph(text("next"))] },
                  ],
                },
              ],
            },
            { taskMarker: null, blocks: [paragraph(text("two"))] },
          ],
        },
      ],
    },
    { kind: "rule" },
    { kind: "codeBlock", language: "ts", info: "ts info", text: "A < B && C" },
    { kind: "codeBlock", language: null, text: "&amp; indented" },
  ]);
  expect(doc("0. a\n\n1. b")[0]).toMatchObject({
    kind: "list",
    start: 0,
    loose: true,
  });
});

test("decodes each complete character reference once, including HTML replacement code points", () => {
  expect(doc("&#128; &#x80; &#0; &#38;amp; &amp;amp;")).toEqual([
    paragraph(text("€ € � &amp; &amp;")),
  ]);
});

test("recognizes only authored mentions in the published Markdown text", () => {
  const mention = (literal: string) => ({
    kind: "mention",
    handle: literal.slice(1).toLowerCase(),
    text: literal,
  });
  expect(
    doc(
      "(**@Vera**), @ops.queue... @all: @build:remote! " +
        "mail@example.test admin@host \\@escaped &#64;entity `@code` " +
        "[@linked](https://example.test/@target)\n\n```\n@block\n```",
    ),
  ).toEqual([
    paragraph(
      text("("),
      { kind: "strong", children: [mention("@Vera")] },
      text("), "),
      mention("@ops.queue..."),
      text(" "),
      mention("@all"),
      text(": "),
      mention("@build:remote"),
      text("! "),
      {
        kind: "linkLabel",
        target: { kind: "mail", href: "mailto:mail@example.test" },
        children: [text("mail@example.test")],
      },
      text(" admin@host @escaped @entity "),
      { kind: "code", text: "@code" },
      text(" "),
      {
        kind: "linkLabel",
        target: { kind: "web", href: "https://example.test/@target" },
        showAddress: true,
        children: [text("@linked")],
      },
    ),
    { kind: "codeBlock", language: null, text: "@block" },
  ]);
});

test("keeps authored HTML anchor labels and code literal", () => {
  const message =
    '<a href="https://example.test">@vera</a> <code>@build</code>';
  expect(doc(message)).toEqual([paragraph(text(message))]);
});

test("keeps decoded characters from creating an email action or changing the mention target", () => {
  const authored =
    "mail&#115;@example.test mail&#95;@example.test @ver&#97; @ver&period;team @vera&#58;org &#64;encoded";
  expect(doc(authored)).toEqual([
    paragraph(
      text(
        "mails@example.test mail_@example.test @vera @ver.team @vera:org @encoded",
      ),
    ),
  ]);
  expect(doc("(@vera&#46;) &amp; after")).toEqual([
    paragraph(
      text("("),
      { kind: "mention", handle: "vera", text: "@vera" },
      text(".) & after"),
    ),
  ]);
});

test("retains only the outer destination for an image description", () => {
  const message =
    "![a \\* b and \\&copy;](https://example.test/escaped) " +
    "![**bold** ~~old~~ and `literal &amp;` ![inner](https://example.test/nested) [&#128;](https://example.test/link)](https://example.test/outer)";
  expect(doc(message)).toEqual([
    paragraph(
      {
        kind: "imageDescription",
        text: "a * b and &copy;",
        illustration: { index: 0, markdown: "https://example.test/escaped" },
        target: { kind: "web", href: "https://example.test/escaped" },
      },
      text(" "),
      {
        kind: "imageDescription",
        text: "bold old and literal &amp; inner €",
        illustration: { index: 1, markdown: "https://example.test/outer" },
        target: { kind: "web", href: "https://example.test/outer" },
      },
    ),
  ]);
});

test("preserves reference destinations, image descriptions and the author’s automatic link label", () => {
  const body =
    "[**guide**][ref] ![sky &amp; sea](https://images.example.test/file) ![](https://images.example.test/empty)\ncustom://room https://example.test/a?x=1&amp;y=2\n\n[ref]: https://example.test/hidden";
  expect(doc(body)).toEqual([
    paragraph(
      {
        kind: "linkLabel",
        target: { kind: "web", href: "https://example.test/hidden" },
        showAddress: true,
        children: [{ kind: "strong", children: [text("guide")] }],
      },
      text(" "),
      {
        kind: "imageDescription",
        text: "sky & sea",
        illustration: {
          index: 0,
          markdown: "https://images.example.test/file",
        },
        target: { kind: "web", href: "https://images.example.test/file" },
      },
      text(" "),
      {
        kind: "imageDescription",
        text: "",
        illustration: {
          index: 1,
          markdown: "https://images.example.test/empty",
        },
        target: { kind: "web", href: "https://images.example.test/empty" },
      },
      { kind: "lineBreak" },
      text("custom://room "),
      {
        kind: "linkLabel",
        target: { kind: "web", href: "https://example.test/a?x=1&y=2" },
        children: [text("https://example.test/a?x=1&amp;y=2")],
      },
    ),
  ]);
});

test("keeps HTML literal and preserves an escaped pipe and neighboring prose", () => {
  const table = "|a|b|\n|-|-|\n|x|y\\| |\n\n";
  const source =
    'Inline <small title="a &amp; b">name</small>\n\n<div class="note">&amp;</div>\n\n' +
    table +
    "After";
  expect(doc(source)).toEqual([
    paragraph(text('Inline <small title="a &amp; b">name</small>')),
    { kind: "literal", text: '<div class="note">&amp;</div>' },
    {
      kind: "table",
      align: [null, null],
      header: [[text("a")], [text("b")]],
      rows: [[[text("x")], [text("y|")]]],
    },
    paragraph(text("After")),
  ]);
});

test.each(["code", "pre", "script", "kbd"])(
  "preserves entity spelling inside a raw HTML %s span and decodes adjacent prose",
  (tag) => {
    const literal = `<${tag}>&amp; &#38;amp; &copy;</${tag}>`;
    expect(doc(`&copy; before ${literal} after &copy;`)).toEqual([
      paragraph(text(`© before ${literal} after ©`)),
    ]);
  },
);

test("preserves the entire raw source of unfamiliar block and inline tokens", () => {
  const tokens = markdown.lexPostMarkdown("before\n\nafter");
  const first = tokens[0];
  if (first?.type !== "paragraph" || !first.tokens)
    throw Error("unexpected fixture");
  first.tokens.push({ type: "future_inline", raw: "::future[&amp;]" });
  tokens.splice(1, 0, { type: "future_block", raw: ":::card\nbody\n:::" });
  vi.spyOn(markdown, "lexPostMarkdown").mockReturnValueOnce(tokens);
  expect(doc("probe")).toEqual([
    paragraph(text("before::future[&amp;]")),
    { kind: "literal", text: ":::card\nbody\n:::" },
    paragraph(text("after")),
  ]);
});

test("lexes once per projection and skips parsing outgoing text without a mention candidate", () => {
  const lex = vi.spyOn(markdown, "lexPostMarkdown");
  expect(composerPostMentions("**ordinary** post")).toEqual({
    channel: [],
    groupCandidates: [],
  });
  expect(lex).not.toHaveBeenCalled();
  const message = "**@here**";
  composerPostMentions(message);
  expect(lex).toHaveBeenCalledExactlyOnceWith(message);
  lex.mockClear();
  const post = { message };
  const display = publishedPostDocument(post);
  expect(lex).toHaveBeenCalledExactlyOnceWith(
    message,
    "channels",
    undefined,
    false,
  );
  lex.mockClear();
  publishedPostDocument(post, "notification");
  expect(lex).toHaveBeenCalledExactlyOnceWith(message, "notification");
  expect(publishedPostDocument(post)).toBe(display);
  expect(lex).toHaveBeenCalledTimes(1);
});

test("an empty mention observation preserves a post's cached Markdown", () => {
  const message = "Keep ~obsolete~ for now";
  const cached = publishedPostDocument({ message });
  expect(cached).toEqual([
    paragraph(
      text("Keep "),
      { kind: "strike", children: [text("obsolete")] },
      text(" for now"),
    ),
  ]);
  expect(publishedPostDocument({ message, channelMentions: {} })).toEqual(
    cached,
  );
  expect(
    publishedPostDocument({
      message,
      channelMentions: {
        other: { displayName: "Other", teamName: "workspace" },
      },
    }),
  ).toEqual(cached);
});

test("keeps trailing tildes literal beside a confirmed channel name", () => {
  const post = {
    message: "~general~release-notes and ~release-notes. ~general~later~",
    channelMentions: {
      general: { displayName: "General", teamName: "workspace" },
      "release-notes": { displayName: "Release Notes", teamName: "workspace" },
    },
  };
  const general = {
    kind: "linkLabel",
    target: { kind: "installationPath", href: "workspace/channels/general" },
    children: [text("~General")],
  } as const;
  const releases = {
    kind: "linkLabel",
    target: {
      kind: "installationPath",
      href: "workspace/channels/release-notes",
    },
    children: [text("~Release Notes")],
  } as const;
  expect(publishedPostDocument(post)).toEqual([
    {
      kind: "paragraph",
      children: [
        general,
        text("~release-notes and "),
        releases,
        text(". "),
        general,
        text("~later~"),
      ],
    },
  ]);
});

test.each([
  [
    "[here](/chat/team/pl/post?x=1&amp;y=2#reply)",
    "sitePath",
    "/chat/team/pl/post?x=1&y=2#reply",
    "here",
    true,
  ],
  ["<a@example.test>", "mail", "mailto:a@example.test", "a@example.test"],
  ["www12.docs.test", "web", "http://www12.docs.test/", "www12.docs.test"],
  [
    '[news](example.org "the "latest" news")',
    "web",
    "http://example.org/",
    "news",
    true,
  ],
  [
    "[plan](docs.org/June  plan)",
    "web",
    "http://docs.org/June%20%20plan",
    "plan",
    true,
  ],
  [
    "[read](docs.org/June (notes)/July)",
    "web",
    "http://docs.org/June%20(notes)/July",
    "read",
    true,
  ],
  [
    "[read](docs.org/June (notes))",
    "web",
    "http://docs.org/June%20(notes)",
    "read",
    true,
  ],
  [
    "[read](公司。中国/新闻)",
    "web",
    "http://xn--55qx5d.xn--fiqs8s/%E6%96%B0%E9%97%BB",
    "read",
    true,
  ],
  [
    "<www12.docs.test/path>",
    "web",
    "http://www12.docs.test/path",
    "www12.docs.test/path",
  ],
  ["team.org/notes", "web", "http://team.org/notes", "team.org/notes"],
  ["http://[::1]:8020", "web", "http://[::1]:8020/", "http://[::1]:8020"],
  [
    "https://пример.рф",
    "web",
    "https://xn--e1afmkfd.xn--p1ai/",
    "https://пример.рф",
  ],
  [
    '[read](docs.test/June notes "Title")',
    "web",
    "http://docs.test/June%20notes",
    "read",
    true,
  ],
  [
    "[read](https://docs.test/June notes)",
    "web",
    "https://docs.test/June%20notes",
    "read",
    true,
  ],
  ["[read]([::1]:8020/notes)", "web", "http://[::1]:8020/notes", "read", true],
  ["[team](team.org)", "web", "http://team.org/", "team", true],
  ["tel:+15550101001", "phone", "tel:+15550101001", "tel:+15550101001"],
  ["[call](tel:1234)", "phone", "tel:1234", "call", true],
  ["www.example.test", "web", "http://www.example.test/", "www.example.test"],
  [
    "[a](HTTPS://EXAMPLE.TEST/путь%2Fu?note=&amp;amp;#x)",
    "web",
    "https://example.test/%D0%BF%D1%83%D1%82%D1%8C%2Fu?note=&amp;#x",
    "a",
    true,
  ],
  [
    "[write](mailto:a@example.test?subject=Release)",
    "mail",
    "mailto:a@example.test?subject=Release",
    "write",
  ],
])(
  "retains the destination and label of %s",
  (source, kind, href, label, showAddress?: boolean) => {
    expect(doc(source)).toEqual([
      paragraph({
        kind: "linkLabel",
        target: { kind, href },
        showAddress,
        children: [text(label)],
      }),
    ]);
  },
);

test("recognizes bare links inside prose without taking punctuation, email or code", () => {
  const [block] = doc(
    "See team.org/page, www12.docs.test, or tel:+1234. Mail a@team.org or type `team.org/demo`.",
  );
  if (block.kind !== "paragraph") throw Error("Missing paragraph");
  expect(
    block.children.flatMap((node) =>
      node.kind === "linkLabel" ? [node.target?.href] : [],
    ),
  ).toEqual([
    "http://team.org/page",
    "http://www12.docs.test/",
    "tel:+1234",
    "mailto:a@team.org",
  ]);
});

test.each([
  "tel:+",
  "tel:1234%23",
  "tel://1234",
  "tel:+1234;ext=456",
  "tel:123?call=1",
  "tel:*123#",
  "java&#x73;cript:run",
  "data:text/plain,hi",
  "custom://room",
  "file:///tmp/map",
  "https://user:pass@host.test/x",
  "https://@host.test/a",
  "//host.test/x",
  "https:///extra.test",
  "room/name",
  "http:/host.test",
  "https://[bad",
  "https://host.test/a&#10;b",
  "/&#92;host.test/path",
  "mailto://host.test",
  "mailto:/notes",
  "",
])("keeps the readable label for a rejected destination %s", (href) => {
  expect(doc(`[**read**](${href})`)).toEqual([
    paragraph({
      kind: "linkLabel",
      target: null,
      children: [{ kind: "strong", children: [text("read")] }],
    }),
  ]);
});

test("a linked image, even inside emphasis, has only the outer destination", () => {
  expect(
    doc("[**![map](https://img.test/map)**](/chat/team/channels/maps)"),
  ).toEqual([
    paragraph({
      kind: "linkLabel",
      target: { kind: "sitePath", href: "/chat/team/channels/maps" },
      showAddress: true,
      children: [
        {
          kind: "strong",
          children: [
            {
              kind: "imageDescription",
              text: "map",
              target: null,
              illustration: {
                index: 0,
                markdown: "https://img.test/map",
              },
            },
          ],
        },
      ],
    }),
  ]);
});

test("preserves extra and short rows, empty cells, inline content and optional alignment", () => {
  const source = [
    "| Name | Result | Score |",
    "| :--- | :---: | ---: |",
    "| [*Aurora*](https://example.test) | | `17` | extra **value** |",
    "| short |",
    "| literal <small>text</small> | escaped \\| here | ![polar](https://example.test/p) |",
  ].join("\n");
  expect(doc(source)).toEqual([
    {
      kind: "table",
      align: ["left", "center", "right"],
      header: [[text("Name")], [text("Result")], [text("Score")]],
      rows: [
        [
          [
            {
              kind: "linkLabel",
              target: { kind: "web", href: "https://example.test/" },
              showAddress: true,
              children: [{ kind: "emphasis", children: [text("Aurora")] }],
            },
          ],
          [],
          [{ kind: "code", text: "17" }],
          [text("extra "), { kind: "strong", children: [text("value")] }],
        ],
        [[text("short")]],
        [
          [text("literal <small>text</small>")],
          [text("escaped | here")],
          [
            {
              kind: "imageDescription",
              text: "polar",
              illustration: { index: 0, markdown: "https://example.test/p" },
              target: { kind: "web", href: "https://example.test/p" },
            },
          ],
        ],
      ],
    },
  ]);
});

test("keeps authored headings when the delimiter row is shorter, and accepts an empty body", () => {
  expect(doc("| a | b |\n| :- |\n| x | y |")).toEqual([
    {
      kind: "table",
      align: ["left"],
      header: [[text("a")], [text("b")]],
      rows: [[[text("x")], [text("y")]]],
    },
  ]);
  expect(doc("| a |\n| - |")).toEqual([
    { kind: "table", align: [null], header: [[text("a")]], rows: [] },
  ]);
  expect(doc("Title\n---")[0]).toMatchObject({ kind: "heading", level: 2 });
  expect(doc("~~~\n| a | b |\n| - | - |\n~~~")[0]).toMatchObject({
    kind: "codeBlock",
  });
});

test("an unindented table follows a list while indented content stays in the item", () => {
  const table = "One | Two\n--- | ---\nleft | right";
  expect(doc(`- Intro\n${table}`)).toMatchObject([
    { kind: "list", items: [{ blocks: [paragraph(text("Intro"))] }] },
    { kind: "table", rows: [[[text("left")], [text("right")]]] },
  ]);
  expect(doc(`- Intro\n\n${table.replace(/^/gmu, "  ")}`)).toMatchObject([
    {
      kind: "list",
      items: [
        {
          blocks: [
            paragraph(text("Intro")),
            { kind: "table", rows: [[[text("left")], [text("right")]]] },
          ],
        },
      ],
    },
  ]);
});

test("table boundaries leave the surrounding paragraph and GFM blocks intact", () => {
  const table = "| One | Two |\n| --- | --- |\n| left | right |";
  const source = [
    "Deployment status:",
    table,
    "- [x] Reviewed",
    "",
    "> Short quotation",
    "",
    "```text",
    "release status",
    "```",
    "",
    "https://example.test/release",
  ].join("\n");
  expect(doc(source)).toMatchObject([
    { kind: "paragraph" },
    { kind: "list", items: [{ taskMarker: "[x]" }] },
    { kind: "quote" },
    { kind: "codeBlock", text: "release status" },
    paragraph({
      kind: "linkLabel",
      target: { kind: "web", href: "https://example.test/release" },
    }),
  ]);
  expect(doc(`Deployment status:\n\n${table}\nafter`)).toMatchObject([
    paragraph(text("Deployment status:")),
    { kind: "table", rows: [[[text("left")], [text("right")]]] },
    paragraph(text("after")),
  ]);
});

test("distinguishes escaped and structural pipes in a long row without changing following prose", () => {
  const long = "x".repeat(15_000);
  const source = [
    "| Name | Version |",
    "| :- | -: |",
    "| Service\\\\| `1\\|2` | " + long + " \\||",
    "",
    "After",
  ].join("\n");
  expect(doc(source)).toEqual([
    {
      kind: "table",
      align: ["left", "right"],
      header: [[text("Name")], [text("Version")]],
      rows: [
        [
          [text("Service\\")],
          [{ kind: "code", text: "1|2" }],
          [text(`${long} |`)],
        ],
      ],
    },
    paragraph(text("After")),
  ]);
});

test("projects authored Mattermost hashtags without swallowing punctuation or other Markdown", () => {
  const tag = (text: string) => ({ kind: "hashtag", text });
  expect(doc("(#Релиз_2.я-3!)/#東京. word#hidden #123 #a")).toEqual([
    paragraph(
      text("("),
      tag("#Релиз_2.я-3"),
      text("!)/"),
      tag("#東京"),
      text(". word#hidden #123 #a"),
    ),
  ]);
  expect(
    doc("**#Tag** \\#escaped `#code` [#label](https://example.test/#fragment)"),
  ).toEqual([
    paragraph(
      { kind: "strong", children: [tag("#Tag")] },
      text(" #escaped "),
      { kind: "code", text: "#code" },
      text(" "),
      {
        kind: "linkLabel",
        target: { kind: "web", href: "https://example.test/#fragment" },
        showAddress: true,
        children: [text("#label")],
      },
    ),
  ]);
  expect(publishedHeadingDocument("План #Релиз.")).toEqual([
    text("План "),
    tag("#Релиз"),
    text("."),
  ]);
});

test("a bare email prefixed with a hash is one search term in published text", () => {
  for (const address of [
    "test@example.com",
    "first+last@example.com",
    "почта@домен.рф",
  ]) {
    const tag = "#" + address;
    expect(doc("See " + tag + ".")).toEqual([
      paragraph(
        text("See "),
        {
          kind: "hashtag",
          text: tag,
          ...(address.includes("example.com") ? { mail: address } : {}),
        },
        text("."),
      ),
    ]);
    expect(publishedHeadingDocument("See " + tag + ".")).toEqual([
      text("See "),
      { kind: "hashtag", text: tag },
      text("."),
    ]);
  }
  for (const source of [
    "\\#test@example.com",
    "word#test@example.com",
    "#<test@example.com>",
    "`#test@example.com`",
    "[#test@example.com](https://example.test)",
  ]) {
    expect(JSON.stringify(doc(source))).not.toContain('"kind":"hashtag"');
  }
});

test("links only whole authored hashtags at visible text boundaries", () => {
  for (const source of [
    "#road\\@example.org",
    "#road&#64;example.org",
    "#road\\+foo@example.org",
    "#road&#64;example&#46;org",
  ]) {
    expect(JSON.stringify(doc(source))).not.toContain('"kind":"hashtag"');
  }
  for (const prefix of ["&#65;", "\\_"]) {
    const address = "test@example.com";
    const nodes = doc(prefix + "#" + address);
    expect(nodes).toEqual([
      paragraph(text((prefix === "&#65;" ? "A" : "_") + "#"), {
        kind: "linkLabel",
        target: { kind: "mail", href: "mailto:" + address },
        children: [text(address)],
      }),
    ]);
  }
  expect(doc("#road\\-map #road\\_map &#65;#hidden &#x41;#hidden")).toEqual([
    paragraph(text("#road-map #road_map A#hidden A#hidden")),
  ]);
  expect(doc("#road-&#109;ap #road._&#x4d;ap")).toEqual([
    paragraph(text("#road-map #road._Map")),
  ]);
  expect(doc("&#40;#road:next")).toEqual([
    paragraph(text("("), { kind: "hashtag", text: "#road" }, text(":next")),
  ]);
});

test.each([
  ["50x76", 50, 76],
  ["50X76", 50, 76],
  ["50x", 50, undefined],
  ["50X", 50, undefined],
  ["X76", undefined, 76],
  ["50", 50, undefined],
  ["x76", undefined, 76],
])(
  "keeps image sizing %s separate from title and address",
  (size, width, height) => {
    const markdown = "https://images.test/день.png";
    for (const address of [markdown, `<${markdown}>`])
      for (const gap of ["   ", "\t", " \t "])
        expect(
          doc(`![Plan](${address}${gap}=${size} "Day &amp; night")`),
        ).toEqual([
          paragraph({
            kind: "imageDescription",
            text: "Plan",
            target: { kind: "web", href: new URL(markdown).href },
            illustration: {
              index: 0,
              markdown,
              width,
              height,
              title: "Day & night",
            },
          }),
        ]);
  },
);

test.each([
  "www12.✪df.ws/1234",
  "कंपनी.भारत/समाचार",
  "www12.example.xn--p1ai/path",
])("opens international domains under a label and in prose: %s", (address) => {
  const href = new URL("http://" + address).href;
  expect(doc(`[site](${address})`)).toEqual([
    paragraph({
      kind: "linkLabel",
      target: { kind: "web", href },
      showAddress: true,
      children: [text("site")],
    }),
  ]);
  expect(doc(`See ${address}`)).toEqual([
    paragraph(text("See "), {
      kind: "linkLabel",
      target: { kind: "web", href },
      children: [text(address)],
    }),
  ]);
});
test("keeps spaces inside balanced paths and separates a final title", () => {
  expect(doc('[read](docs.org/(June notes) "title")')).toEqual([
    paragraph({
      kind: "linkLabel",
      target: { kind: "web", href: "http://docs.org/(June%20notes)" },
      showAddress: true,
      children: [text("read")],
    }),
  ]);
});
test.each([
  "。次へ",
  "，次へ",
  "。",
  "，",
  "！",
  "」",
  "』",
  "】",
  "）",
  "］",
  "｝",
])("leaves %s after the phone address", (mark) => {
  expect(doc("電話 tel:+1234" + mark)).toEqual([
    paragraph(
      text("電話 "),
      {
        kind: "linkLabel",
        target: { kind: "phone", href: "tel:+1234" },
        children: [text("tel:+1234")],
      },
      text(mark),
    ),
  ]);
});

test.each([
  ['"', '"'],
  ["[", "]"],
  ["«", "»"],
  ["（", "）。"],
  ["(", "),then"],
  ["：", "。"],
  ["“", "”"],
])("keeps %s around phone links as prose", (left, right) => {
  expect(doc("Call " + left + "tel:+1234" + right)).toEqual([
    paragraph(
      text("Call " + left),
      {
        kind: "linkLabel",
        target: { kind: "phone", href: "tel:+1234" },
        children: [text("tel:+1234")],
      },
      text(right),
    ),
  ]);
});
test.each(["”", "！", "】", "，", "。"])(
  "keeps trailing %s outside web paths",
  (mark) => {
    expect(doc("See www12.docs.test/page" + mark)).toEqual([
      paragraph(
        text("See "),
        {
          kind: "linkLabel",
          target: { kind: "web", href: "http://www12.docs.test/page" },
          children: [text("www12.docs.test/page")],
        },
        text(mark),
      ),
    ]);
  },
);
test.each(["www.info@example.org", "www12.info@example.org"])(
  "keeps %s an email autolink",
  (address) => {
    expect(doc("Write <" + address + ">")).toEqual([
      paragraph(text("Write "), {
        kind: "linkLabel",
        target: { kind: "mail", href: "mailto:" + address },
        children: [text(address)],
      }),
    ]);
  },
);
test("retains apostrophes inside the single quoted title", () => {
  expect(doc("[read](docs.org/June notes 'John's notes')")).toEqual([
    paragraph({
      kind: "linkLabel",
      target: { kind: "web", href: "http://docs.org/June%20notes" },
      showAddress: true,
      children: [text("read")],
    }),
  ]);
});

test.each(["www.info@example.org", "www12.info@example.org"])(
  "keeps bare %s an email autolink",
  (address) => {
    expect(doc("Write " + address)).toEqual([
      paragraph(text("Write "), {
        kind: "linkLabel",
        target: { kind: "mail", href: "mailto:" + address },
        children: [text(address)],
      }),
    ]);
  },
);
test.each(["alpha[beta", "alpha]beta"])(
  "preserves internal brackets in %s",
  (path) => {
    const href = "https://example.test/" + path;
    expect(doc(href)).toEqual([
      paragraph({
        kind: "linkLabel",
        target: { kind: "web", href },
        children: [text(href)],
      }),
    ]);
  },
);
test.each([
  "custom://example.com/team.org/page",
  "custom://example.com/(team.org/page)",
  "See custom://example.com/(team.org/page)",
  "custom://www12.example.com/team.org/page",
  "custom:team.org/page",
  "See xmpp:reader@example.org/(team.org/path)",
  "See custom://example.org/[team.org/path]",
  "See custom://example.org/[[team.org/path]]",
  "See xmpp:reader@example.org/[[team.org/path]]",
  "See xmpp:reader@example.org/[team.org/path]",
  "See ftp://example.org/a（term.org/path）",
  "https://reader！:password@example.org/path",
  "custom:/example.com/(team.org/page)",
  "custom:example.com/(team.org/page)",
  "See custom:/foo(team.org/page)",
  "See custom:foo(team.org/page)",
])("does not promote part of %s to HTTP", (source) => {
  expect(doc(source)).toEqual([paragraph(text(source))]);
});
test.each([
  ["June '24/report", "June%20'24/report"],
  ['June "notes"/July', "June%20%22notes%22/July"],
  ["June (notes)", "June%20(notes)"],
])("preserves %s without a final quoted title", (path, encoded) => {
  expect(doc("[read](docs.org/" + path + ")")).toEqual([
    paragraph({
      kind: "linkLabel",
      target: { kind: "web", href: "http://docs.org/" + encoded },
      showAddress: true,
      children: [text("read")],
    }),
  ]);
});

test.each([
  [
    "https://example.test/area(甲，乙)/next",
    "https://example.test/area(%E7%94%B2%EF%BC%8C%E4%B9%99)/next",
  ],
  [
    "https://example.test/area((a(b)))/next",
    "https://example.test/area((a(b)))/next",
  ],
  ["https://example。org/path", "https://example.org/path"],
  ["https://example．org/path", "https://example.org/path"],
  [
    "https://example.org/a/affaire-d’hier/details",
    "https://example.org/a/affaire-d%E2%80%99hier/details",
  ],
])("keeps Unicode punctuation inside %s", (source, href) => {
  expect(doc(source)).toEqual([
    paragraph({
      kind: "linkLabel",
      target: { kind: "web", href },
      children: [text(source)],
    }),
  ]);
});

test("a backslash cannot balance an unmatched destination parenthesis", () => {
  expect(doc("[read](docs.org/a \\(b)")).toEqual([
    paragraph(text("[read](docs.org/a (b)")),
  ]);
});

test.each([
  "tel:+1234;ext=456",
  "tel:123?call=1",
  "tel:+123.456",
  "tel:1234%23",
])("does not split a phone prefix out of %s", (source) => {
  expect(doc(source)).toEqual([paragraph(text(source))]);
});

test("allows a symbol in a numbered www autolink", () => {
  expect(doc("<www12.✪df.ws/1234>")).toEqual([
    paragraph({
      kind: "linkLabel",
      target: { kind: "web", href: "http://www12.xn--df-oiy.ws/1234" },
      children: [text("www12.✪df.ws/1234")],
    }),
  ]);
});

test.each(["", " 'title\"", " \"title'"])(
  "shares spaced destinations and quoted titles with headings %s",
  (title) => {
    const source = `[plan](docs.org/June notes${title})`;
    const link = {
      kind: "linkLabel",
      target: { kind: "web", href: "http://docs.org/June%20notes" },
      showAddress: true,
      children: [text("plan")],
    };
    expect(doc(source)).toEqual([paragraph(link)]);
    expect(publishedHeadingDocument(source)).toEqual([link, text("")]);
  },
);

test.each(["tel:+1234)456", "tel:+1234（456）", "tel:+1234］７"])(
  "keeps digits on both sides of punctuation inert in %s",
  (source) => {
    expect(doc("Call " + source)).toEqual([paragraph(text("Call " + source))]);
  },
);
test("keeps Markdown after a colon in prose", () => {
  expect(doc("Task:run`npm`")).toEqual([
    paragraph(text("Task:run"), { kind: "code", text: "npm" }),
  ]);
  expect(doc("Status:ready[plan](https://example.org)")).toEqual([
    paragraph(text("Status:ready"), {
      kind: "linkLabel",
      target: { kind: "web", href: "https://example.org/" },
      showAddress: true,
      children: [text("plan")],
    }),
  ]);
});

test("keeps balanced nested parentheses in a final title", () => {
  const source = '[read](https://example.org/a "Title (draft (1))")';
  const link = {
    kind: "linkLabel",
    target: { kind: "web", href: "https://example.org/a" },
    showAddress: true,
    children: [text("read")],
  };
  expect(doc(source)).toEqual([paragraph(link)]);
  expect(publishedHeadingDocument(source)).toEqual([link, text("")]);
  expect(markdown.lexPostMarkdown(source)[0]).toMatchObject({
    tokens: [{ title: "Title (draft (1))" }],
  });
});

test("preserves Markdown escapes and images beside colon-delimited prose", () => {
  expect(doc("Task:ready\\*more")).toEqual([
    paragraph(text("Task:ready*more")),
  ]);
  expect(doc("Status:ready![plan](https://example.org/plan.png)")).toEqual([
    paragraph(text("Status:ready"), {
      kind: "imageDescription",
      illustration: { index: 0, markdown: "https://example.org/plan.png" },
      target: { kind: "web", href: "https://example.org/plan.png" },
      text: "plan",
    }),
  ]);
});

test.each(["。次へ", "！次へ", "）次へ"])(
  "leaves %s after a URL with nested parentheses",
  (rest) => {
    const href = "https://example.org/area((甲，乙))/path";
    expect(doc("See " + href + rest)).toEqual([
      paragraph(
        text("See "),
        {
          kind: "linkLabel",
          target: { kind: "web", href: new URL(href).href },
          children: [text(href)],
        },
        text(rest),
      ),
    ]);
  },
);

test.each([
  "https://example.org/?x=[a[b]c]",
  "https://e.test/a[甲，乙]/next",
  "https://www12。✪df.ws/1234",
  "https://www12．✪df.ws/1234",
])("preserves %s within surrounding prose", (href) => {
  expect(doc("See [" + href + "], now")).toEqual([
    paragraph(
      text("See ["),
      {
        kind: "linkLabel",
        target: { kind: "web", href: new URL(href).href },
        children: [text(href)],
      },
      text("], now"),
    ),
  ]);
});
test("preserves a domain in ordinary prose brackets", () => {
  expect(doc("See [team.org/path]")).toEqual([
    paragraph(
      text("See ["),
      {
        kind: "linkLabel",
        target: { kind: "web", href: "http://team.org/path" },
        children: [text("team.org/path")],
      },
      text("]"),
    ),
  ]);
});
test.each(["Title ) note", "Title ( note", "title\\"])(
  "keeps literal characters in quoted title %s",
  (title) => {
    const source = '[read](https://example.test/a "' + title + '")';
    const link = {
      kind: "linkLabel",
      target: { kind: "web", href: "https://example.test/a" },
      showAddress: true,
      children: [text("read")],
    };
    expect(doc(source)).toEqual([paragraph(link)]);
    expect(publishedHeadingDocument(source)).toEqual([link, text("")]);
    expect(markdown.lexPostMarkdown(source)[0]).toMatchObject({
      tokens: [{ title }],
    });
  },
);
test("uses the WebApp depth limit for spaced destinations", () => {
  const source = "[read](docs.org/June notes (((draft))))";
  expect(doc(source)).toEqual([paragraph(text(source))]);
});

test("keeps a second link separate from a quoted path segment", () => {
  const [block] = doc(
    '[one](docs.org/June "notes"/day) [two](docs.org/foo "title")',
  );
  expect(block).toMatchObject({
    children: [
      {
        kind: "linkLabel",
        target: { href: "http://docs.org/June%20%22notes%22/day" },
      },
      text(" "),
      { kind: "linkLabel", target: { href: "http://docs.org/foo" } },
    ],
  });
});

test.each(["before ) [after]", "title [x](y)", "](a)", "(')"])(
  "allows literal Markdown in the title %s",
  (title) => {
    const source = '[read](https://example.test/a "' + title + '")';
    const link = {
      kind: "linkLabel",
      target: { kind: "web", href: "https://example.test/a" },
      showAddress: true,
      children: [text("read")],
    };
    expect(doc(source)).toEqual([paragraph(link)]);
    expect(publishedHeadingDocument(source)).toEqual([link, text("")]);
    expect(markdown.lexPostMarkdown(source)[0]).toMatchObject({
      tokens: [{ title }],
    });
  },
);
test.each([
  "https://example.test/area{a，b}/next",
  "https://example.org/?q=東京，横浜&area=all",
])(
  "keeps punctuation inside %s and leaves the sentence ending outside",
  (href) => {
    expect(doc("See " + href + "。")).toEqual([
      paragraph(
        text("See "),
        {
          kind: "linkLabel",
          target: { kind: "web", href: new URL(href).href },
          children: [text(href)],
        },
        text("。"),
      ),
    ]);
  },
);
test.each(["tel:+1234)456", "tel:+1234（456）"])(
  "does not partially link %s in a card heading",
  (phone) => {
    expect(publishedHeadingDocument("Call " + phone)).toEqual([
      text("Call " + phone),
    ]);
  },
);
test("retains underscore delimiters after a colon", () => {
  expect(doc("Status:ready(_note_)")).toEqual([
    paragraph(
      text("Status:ready("),
      { kind: "emphasis", children: [text("note")] },
      text(")"),
    ),
  ]);
  expect(doc("Status:ready!__bold__")).toEqual([
    paragraph(text("Status:ready!"), {
      kind: "strong",
      children: [text("bold")],
    }),
  ]);
});

test.each([
  ["Call ", "; then send a message"],
  ["予約、", "。"],
  ["連絡，", "。"],
])("matches complete phone links between %s and %s", (before, after) => {
  const href = "tel:+1234";
  const source = before + href + after;
  const parts = [
    text(before),
    {
      kind: "linkLabel",
      target: { kind: "phone", href },
      children: [text(href)],
    },
    text(after),
  ];
  expect(doc(source)).toEqual([paragraph(...parts)]);
  expect(publishedHeadingDocument(source)).toEqual(parts);
});
test("does not send a prefix of a phone number with parameters from a heading", () => {
  const source = "Call tel:+1234;ext=456";
  expect(publishedHeadingDocument(source)).toEqual([text(source)]);
});

test("consumes ordinary spaces and emoji in the outgoing timeline", () => {
  expect(doc("Response lost")).toEqual([paragraph(text("Response lost"))]);
  const first = markdown.lexPostMarkdown("  **First** 🐻‍❄️\n");
  expect(first[0]).toMatchObject({
    type: "paragraph",
    tokens: expect.arrayContaining([
      { type: "text", raw: " 🐻‍❄️", text: " 🐻‍❄️", escaped: false },
    ]),
  });
});

test("a tab before image dimensions does not change ordinary links", () => {
  const url = "https://images.test/plan.png";
  expect(doc(`[Plan](${url}\t=75x40)`)).toEqual([
    paragraph(
      text("[Plan]("),
      {
        kind: "linkLabel",
        target: { kind: "web", href: url },
        children: [text(url)],
      },
      text("\t=75x40)"),
    ),
  ]);
});

test("a size does not change Markdown escapes in the source URL", () => {
  const message = String.raw`![Chart](https://img.test/plot\(x =20x20)`;
  expect(doc(message)).toMatchObject([
    {
      children: [
        {
          kind: "imageDescription",
          illustration: {
            markdown: "https://img.test/plot(x",
            width: 20,
            height: 20,
          },
        },
      ],
    },
  ]);
});

test("server-controlled inline TeX keeps Markdown syntax literal inside math", () => {
  const post = { message: "Area $a_b^2 + *x* + @name$ and $z$." };
  const ordinary = publishedPostDocument(post);
  expect(publishedPostDocument(post, "channels", true)).toEqual([
    paragraph(
      text("Area "),
      { kind: "formula", text: "$a_b^2 + *x* + @name$" },
      text(" and "),
      { kind: "formula", text: "$z$" },
      text("."),
    ),
  ]);
  expect(publishedPostDocument(post)).toEqual(ordinary);
  for (const message of [
    "\\$x$",
    "abc$x$",
    "ada@example.com$x$",
    "$x$abc",
    "$a\nb$",
    "`$x$`",
    "https://example.test/$a$/",
    "[site](https://example.test/$x$)",
  ]) {
    expect(publishedPostDocument({ message }, "channels", true)).toEqual(
      doc(message),
    );
  }
});

test.each([
  ["__", "strong"],
  ["_", "emphasis"],
  ["**", "strong"],
])("allows TeX after a complete %s span", (marker, kind) => {
  const post = { message: marker + "Area" + marker + "$x^2$." };
  expect(publishedPostDocument(post, "channels", true)).toEqual([
    paragraph(
      { kind, children: [text("Area")] },
      { kind: "formula", text: "$x^2$" },
      text("."),
    ),
  ]);
});
test("keeps a bare mailto query literal before the next formula", () => {
  const address = "mailto:ada@example.test?subject=$x$&body=$z$ now ";
  const message = address + "$a$";
  const parsed = publishedPostDocument({ message }, "channels", true);
  expect(parsed).toEqual([
    paragraph(
      {
        kind: "linkLabel",
        target: { kind: "mail", href: "mailto:ada@example.test" },
        children: [text("mailto:ada@example.test")],
      },
      text("?subject=$x$&body=$z$ now "),
      { kind: "formula", text: "$a$" },
    ),
  ]);
});

test.each([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
])("resumes inline math after %s-delimited email URLs", (open, close) => {
  const message = open + "mailto:ada@example.test?subject=$x$" + close + "$a$";
  const blocks = publishedPostDocument({ message }, "channels", true);
  expect(
    blocks[0].kind === "paragraph" &&
      blocks[0].children.filter((node) => node.kind === "formula"),
  ).toEqual([{ kind: "formula", text: "$a$" }]);
});

test("nested mail query parentheses do not disable normal Markdown or expose TeX", () => {
  for (const query of [
    "a(b(c)d)&body=$x$",
    "**bold**",
    "`code`",
    "\\*",
    "**bold**&body=$x$",
    "**$x$**",
    "`$x$ now`",
    "**$x$ now**",
    "**$x$**&body=*$z$*",
  ]) {
    const message = "(mailto:a@b.co?subject=" + query + ")";
    expect(publishedPostDocument({ message }, "channels", true)).toEqual(
      doc(message),
    );
    const [block] = publishedPostDocument(
      { message: message + "$a$" },
      "channels",
      true,
    );
    expect(
      block.kind === "paragraph" &&
        block.children.filter((node) => node.kind === "formula"),
    ).toEqual([{ kind: "formula", text: "$a$" }]);
  }
});

test("opens TeX after whitespace following a bare email", () => {
  const [block] = publishedPostDocument(
    { message: "ada@example.com $x$" },
    "channels",
    true,
  );
  expect(block.kind === "paragraph" && block.children.at(-1)).toEqual({
    kind: "formula",
    text: "$x$",
  });
});

test("TeX retains escaped pipes while code and prose use a literal table pipe", () => {
  const expression = "$\\left\\|x\\right\\|$";
  const message =
    "| Formula | Text |\n|-|-|\n| " + expression + " | a\\|b `c\\|d` |";
  const [block] = publishedPostDocument({ message }, "channels", true);
  expect(block.kind === "table" && block.rows[0]).toEqual([
    [{ kind: "formula", text: expression }],
    [text("a|b "), { kind: "code", text: "c|d" }],
  ]);
});

test.each([true, false])(
  "angle links keep their table pipe beside TeX (enabled %s)",
  (enabled) => {
    const expression = "$\\left\\|x\\right\\|$";
    const message =
      "| Formula | Link |\n|-|-|\n| " +
      expression +
      " | <https://example.test/a\\|b> |";
    const [block] = publishedPostDocument({ message }, "channels", enabled);
    const href = "https://example.test/a|b";
    expect(block.kind === "table" && block.rows[0][1]).toMatchObject([
      {
        kind: "linkLabel",
        target: { kind: "web", href },
        children: [text(href)],
      },
    ]);
    if (enabled)
      expect(block.kind === "table" && block.rows[0][0]).toEqual([
        { kind: "formula", text: expression },
      ]);
  },
);

test.each([
  "ftp://example.test/~$x$",
  "xmpp:ada@example.test?subject=~$x$",
  "xmpp:ada@example.com?subject=**$x$**",
  "ftp:example.com/?subject=**$x$**",
  "mailto:ada@example.test,bob@example.test?subject=$x$",
])("keeps dollar pairs in %s literal", (address) => {
  expect(publishedPostDocument({ message: address }, "channels", true)).toEqual(
    doc(address),
  );
  const [block] = publishedPostDocument(
    { message: address + " and $a$" },
    "channels",
    true,
  );
  expect(
    block.kind === "paragraph" &&
      block.children.filter((n) => n.kind === "formula"),
  ).toEqual([{ kind: "formula", text: "$a$" }]);
});
test("formula operators cannot close a surrounding strong span", () => {
  expect(
    publishedPostDocument(
      { message: "**Formula $x*_i$ now**" },
      "channels",
      true,
    ),
  ).toEqual([
    paragraph({
      kind: "strong",
      children: [
        text("Formula "),
        { kind: "formula", text: "$x*_i$" },
        text(" now"),
      ],
    }),
  ]);
});

test.each(["*", "**", "_", "__"])(
  "a currency symbol does not consume closing %s",
  (marker) => {
    const message = marker + "Price $5" + marker + " and the symbol $.";
    expect(publishedPostDocument({ message }, "channels", true)).toEqual(
      doc(message),
    );
  },
);
test.each([true, false])(
  "table references and TeX use their own escapes (enabled %s)",
  (enabled) => {
    const expression = "$\\left\\|x\\right\\|$";
    const message =
      "| Formula | Link | Picture |\n|-|-|-|\n| " +
      expression +
      " | [name][a\\|b] | ![sample][a\\|b] |\n\n[a|b]: https://example.test/";
    const [block] = publishedPostDocument({ message }, "channels", enabled);
    const target = { kind: "web", href: "https://example.test/" };
    if (block.kind !== "table") throw Error("missing table");
    expect(block.rows[0][1]).toMatchObject([{ kind: "linkLabel", target }]);
    expect(block.rows[0][2]).toMatchObject([
      { kind: "imageDescription", target },
    ]);
    if (enabled)
      expect(block.rows[0][0]).toEqual([{ kind: "formula", text: expression }]);
  },
);

test.each(["*", "**", "_", "__"])(
  "punctuation and adjacent formulas keep closing %s",
  (marker) => {
    const price = marker + "Total $5" + marker;
    const message = price + ", then symbol $.";
    expect(publishedPostDocument({ message }, "channels", true)).toEqual(
      doc(message),
    );
    const expr = "$\\frac{a}{b}$";
    const [block] = publishedPostDocument(
      { message: price + expr },
      "channels",
      true,
    );
    expect(block.kind === "paragraph" && block.children).toEqual([
      {
        kind: marker.length === 1 ? "emphasis" : "strong",
        children: [text("Total $5")],
      },
      { kind: "formula", text: expr },
    ]);
  },
);
test.each(["*", "**"])(
  "a spaced multiplication operator stays inside %s",
  (marker) => {
    const message = marker + "Formula $x* y$ shows" + marker;
    expect(publishedPostDocument({ message }, "channels", true)).toEqual([
      paragraph({
        kind: marker.length === 1 ? "emphasis" : "strong",
        children: [
          text("Formula "),
          { kind: "formula", text: "$x* y$" },
          text(" shows"),
        ],
      }),
    ]);
  },
);
