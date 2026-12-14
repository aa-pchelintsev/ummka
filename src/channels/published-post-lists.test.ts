import { expect, test } from "vitest";
import { lexPostMarkdown } from "../mattermost/post-markdown-lexer.ts";
import { publishedPostDocument } from "./published-post-document.ts";

const doc = (message: string) => publishedPostDocument({ message });

test("keeps all twelve ordinals when short sublists interrupt the sequence", () => {
  const message = Array.from({ length: 12 }, (_, i) => {
    const n = i + 1;
    const indent = " ".repeat(String(n).length + 1);
    const children = [4, 5, 10].includes(n)
      ? `\n${indent}- First\n${indent}- Second`
      : "";
    return `${n}. Item ${n}${children}`;
  }).join("\n");
  const blocks = doc(message);
  expect(blocks).toHaveLength(1);
  const [list] = blocks;
  if (list.kind !== "list") throw Error("Missing list");
  expect(list.start).toBe(1);
  expect(list.items).toHaveLength(12);
  for (const n of [4, 5, 10]) {
    expect(list.items[n - 1].blocks).toMatchObject([
      { kind: "paragraph" },
      { kind: "list", start: null, items: [{}, {}] },
    ]);
  }
  expect(lexPostMarkdown(message)[0].raw).toBe(message);
});

test.each([" ", "  ", "   ", "    ", "\t"])(
  "keeps numbered children at %j indent",
  (indent) => {
    expect(
      doc(`9. Plan\n${indent}3. First\n${indent}4. Second\n10. Done`),
    ).toMatchObject([
      {
        kind: "list",
        start: 9,
        items: [
          {
            blocks: [
              { kind: "paragraph" },
              { kind: "list", start: 3, items: [{}, {}] },
            ],
          },
          { blocks: [{ kind: "paragraph" }] },
        ],
      },
    ]);
  },
);

test("starts a list after prose and returns to prose after a simple item", () => {
  expect(doc("Plan\n9. First\n1. Second\nTotal")).toMatchObject([
    { kind: "paragraph" },
    { kind: "list", start: 9, items: [{}, {}] },
    { kind: "paragraph", children: [{ text: "Total" }] },
  ]);
});

test("groups mixed bullets and keeps nested tasks and quotes in their own items", () => {
  expect(
    doc("* Alpha\n- Beta\n  + [x] Done\n  - [ ] Later\n+ Gamma"),
  ).toMatchObject([
    {
      kind: "list",
      start: null,
      items: [
        {},
        {
          blocks: [
            {},
            {
              kind: "list",
              items: [{ taskMarker: "[x]" }, { taskMarker: "[ ]" }],
            },
          ],
        },
        {},
      ],
    },
  ]);
  expect(doc("1. Notes\n  > Quoted\n2. End")).toMatchObject([
    { kind: "list", items: [{ blocks: [{}, { kind: "quote" }] }, {}] },
  ]);
});

test("keeps nested code literal, including list-like lines, and leaves the following block intact", () => {
  expect(
    doc("10. Notes\n  ~~~txt\n  - one\n  1. two\n  ~~~\n11. End\n\nAfter"),
  ).toMatchObject([
    {
      kind: "list",
      items: [
        { blocks: [{}, { kind: "codeBlock", text: "- one\n1. two" }] },
        {},
      ],
    },
    { kind: "paragraph", children: [{ text: "After" }] },
  ]);
});

test("a quoted parent retains its children without swallowing the next line", () => {
  expect(doc("> 1. Alpha\n>   - Child\n> 2. Beta\n\nEnd")).toMatchObject([
    {
      kind: "quote",
      blocks: [
        { kind: "list", items: [{ blocks: [{}, { kind: "list" }] }, {}] },
      ],
    },
    { kind: "paragraph" },
  ]);
});

test("nested items keep their original source through blank lines and stop before a new block", () => {
  const message =
    "9. Plan\n  - First\n    + Deep\n  - Last\n\n10. Done\n   - Second\n\n# Next";
  const [list] = lexPostMarkdown(message);
  if (list.type !== "list") throw Error("Missing list");
  expect(list.raw).toBe(message.split("\n\n#")[0]);
  expect(list.items.map((item: { raw: string }) => item.raw).join("")).toBe(
    list.raw,
  );
  expect(doc(message)).toMatchObject([
    {
      kind: "list",
      items: [
        {
          blocks: [
            {},
            { kind: "list", items: [{ blocks: [{}, { kind: "list" }] }, {}] },
          ],
        },
        {},
      ],
    },
    { kind: "heading" },
  ]);
});

test("supports mixed markers at one level and leaves separate parenthesized lists alone", () => {
  expect(doc("0. First\n- Second\n+ Third\n\n1) Next")).toMatchObject([
    { kind: "list", start: 0, items: [{}, {}, {}] },
    { kind: "list", start: 1, items: [{}] },
  ]);
});

test("one tab under a three-digit number still introduces a sublist", () => {
  expect(
    doc("100. Parent\n\n\t- First\n\t- Second\n\n101. Next"),
  ).toMatchObject([
    {
      kind: "list",
      start: 100,
      items: [{ blocks: [{}, { kind: "list", items: [{}, {}] }] }, {}],
    },
  ]);
});

test("an empty numbered parent can interrupt prose and contain a short sublist", () => {
  expect(doc("Plan\n8. \n  - Child\n9. Done")).toMatchObject([
    { kind: "paragraph", children: [{ text: "Plan" }] },
    {
      kind: "list",
      start: 8,
      items: [
        { blocks: [{ kind: "list", items: [{}] }] },
        { blocks: [{ children: [{ text: "Done" }] }] },
      ],
    },
  ]);
});

test.each(["Deep", "[x] Deep"])(
  "a shorter positive indent nests %s between siblings",
  (child) => {
    expect(
      doc(`- Parent\n    - First\n   - ${child}\n    - Last`),
    ).toMatchObject([
      {
        kind: "list",
        items: [
          {
            blocks: [
              { kind: "paragraph" },
              {
                kind: "list",
                items: [
                  {
                    blocks: [
                      { children: [{ text: "First" }] },
                      {
                        kind: "list",
                        items: [{ blocks: [{ children: [{ text: "Deep" }] }] }],
                      },
                    ],
                  },
                  { blocks: [{ children: [{ text: "Last" }] }] },
                ],
              },
            ],
          },
        ],
      },
    ]);
  },
);

test.each(["channels", "mention"] as const)(
  "two blank lines separate mixed lists in %s",
  (projection) => {
    const lists = lexPostMarkdown(
      "9. First\n\n\n- Unordered",
      projection,
    ).filter((token) => token.type === "list");
    expect(lists).toMatchObject([
      { ordered: true, start: 9, items: [{}] },
      { ordered: false, items: [{}] },
    ]);
  },
);

test("a grandchild at the outer text column stays with its preceding sibling", () => {
  const message = "- Parent\n   - First\n    - Second\n  - Third\n- End";
  const children = {
    kind: "list",
    items: [
      { blocks: [{ children: [{ text: "Second" }] }] },
      { blocks: [{ children: [{ text: "Third" }] }] },
    ],
  };
  const first = { blocks: [{ children: [{ text: "First" }] }, children] };
  expect(doc(message)).toMatchObject([
    {
      kind: "list",
      items: [
        { blocks: [{ kind: "paragraph" }, { kind: "list", items: [first] }] },
        { blocks: [{ children: [{ text: "End" }] }] },
      ],
    },
  ]);
});

test.each([
  "- Example\n      ~~~text\n      sample",
  "9. First\n       ~~~text\n       sample",
  "9.     ~~~text\n       sample",
  "9. First\n   ~~~text\n   sample",
])("two blank lines before a new sibling end %j", (source) => {
  expect(doc(`${source}\n\n\n- Outside`)).toMatchObject([
    { kind: "list", items: [{}] },
    { kind: "list", start: null, items: [{}] },
  ]);
});

test.each(["\n", "\n\n"])(
  "outdented bullets retain the list boundary at %j",
  (gap) => {
    const message = `9. Parent\n    - Child\n - Bravo${gap} 7. Charlie\n10. End`;
    const bullet = { kind: "list", start: null, items: [{}] };
    const following =
      gap.length === 2
        ? [bullet, { kind: "list", start: 7, items: [{}] }]
        : [{ ...bullet, items: [{}, {}] }];
    expect(doc(message)).toMatchObject([
      {
        kind: "list",
        start: 9,
        items: [
          {
            blocks: [{ kind: "paragraph" }, bullet, ...following],
          },
          {},
        ],
      },
    ]);
  },
);

test("short-indented parenthesized markers keep their own start number", () => {
  expect(doc("9. Parent\n  2) Child\n  3) Next")).toMatchObject([
    { kind: "list", start: 9, items: [{}] },
    { kind: "list", start: 2, items: [{}, {}] },
  ]);
});

test("a short-indented definition still resolves a reference before the list", () => {
  expect(
    doc("[Read][r]\n\n1.    Parent\n  [r]: https://example.test/guide"),
  ).toMatchObject([
    {
      kind: "paragraph",
      children: [
        {
          kind: "linkLabel",
          target: { href: "https://example.test/guide" },
          children: [{ text: "Read" }],
        },
      ],
    },
    { kind: "list", items: [{ blocks: [{ children: [{ text: "Parent" }] }] }] },
  ]);
});

test("a space followed by a tab matches five spaces in the WebApps", () => {
  const message = "10. Parent\n     - First\n \t- Second\n11. Next";
  expect(doc(message)).toMatchObject([
    {
      kind: "list",
      items: [{ blocks: [{}, { kind: "list", items: [{}, {}] }] }, {}],
    },
  ]);
  expect(lexPostMarkdown(message)[0].raw).toBe(message);
});

test("a sibling can open its own code fence on the marker line", () => {
  expect(
    doc("1. Parent\n   ~~~\n   sample\n2. ~~~js\n   example\n   ~~~"),
  ).toMatchObject([
    {
      kind: "list",
      items: [
        {},
        { blocks: [{ kind: "codeBlock", language: "js", text: "example" }] },
      ],
    },
  ]);
});

test.each(["==", "---"])(
  "a setext underline %s binds before the list marker",
  (underline) => {
    expect(doc(`1. Parent\n  ${underline}\n    - Example`)).toMatchObject([
      { kind: "heading", children: [{ text: "1. Parent" }] },
      { kind: "codeBlock", text: "- Example" },
    ]);
  },
);

test.each(["==", "---"])(
  "a later item retains its own setext heading with %s",
  (underline) => {
    expect(doc(`1. A\n2. B\n  ${underline}\n    - Child`)).toMatchObject([
      {
        kind: "list",
        items: [
          {},
          {
            blocks: [
              { kind: "heading", children: [{ text: "B" }] },
              { kind: "list", items: [{}] },
            ],
          },
        ],
      },
    ]);
  },
);

test("quoted code on the next sibling's marker line stays in that item", () => {
  expect(
    doc("1. Parent\n   ~~~\n   sample\n2. > ~~~js\n   example\n   ~~~"),
  ).toMatchObject([
    {
      kind: "list",
      items: [
        {},
        {
          blocks: [
            {
              kind: "quote",
              blocks: [{ kind: "codeBlock", language: "js", text: "example" }],
            },
          ],
        },
      ],
    },
  ]);
});

test("the WebApps accept a ten-digit start after prose", () => {
  const message = "Plan\n1234567890. First\n1234567891. Second";
  expect(doc(message)).toMatchObject([
    { kind: "paragraph", children: [{ text: "Plan" }] },
    {
      kind: "list",
      start: 1234567890,
      items: [
        { blocks: [{ children: [{ text: "First" }] }] },
        { blocks: [{ children: [{ text: "Second" }] }] },
      ],
    },
  ]);
});

test("a detached closer cannot swallow the item after indented code", () => {
  expect(
    doc("1. Parent\n  ~~~text\n  example\n\n\n    sample\n~~~\n2. Next"),
  ).toMatchObject([
    { kind: "list" },
    { kind: "codeBlock", text: "sample\n" },
    { kind: "paragraph" },
    { kind: "list", start: 2 },
  ]);
});
