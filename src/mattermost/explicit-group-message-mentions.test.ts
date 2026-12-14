import { expect, test } from "vitest";
import { hasExplicitGroupMessageMention } from "./explicit-group-message-mentions.ts";

const keys = ["@me", "@all", "снег", "spark", "@aurora"]
  .map((key) => ({ key, caseSensitive: false }))
  .concat({ key: "Robin", caseSensitive: true });

// The same body inputs were executed against the WebApp notification rule and
// its pinned Marked on both supported tags. Adjacent shortcodes follow 12.1.0.
test.each([
  ["ordinary text", "meeting", false],
  ["literal handle", "@Me hello", true],
  ["handle prefix", "@meteor", false],
  ["handle then hyphen", "@me-later", true],
  ["handle then underscore and letter", "@me_next", false],
  ["handle then closing underscore", "@me__ ", true],
  ["in inline code", "`@me`", false],
  ["in fenced code", "```\n@me\n```", false],
  ["link label", "[@me](https://example.org)", true],
  ["only link destination", "[read](https://example.org/@me)", false],
  [
    "link destination inside literal HTML",
    "<div>\n[Read this](https://example.org/@me)\n</div>",
    false,
  ],
  ["inline code inside literal HTML", "<div>\n`@me`\n</div>", false],
  ["fenced code inside literal HTML", "<div>\n```\n@me\n```\n</div>", false],
  ["explicit text inside literal HTML", "<div>\nRead this @me\n</div>", true],
  ["indented text inside literal HTML", "<div>\n    Thanks @me\n</div>", true],
  ["indented code outside surrounding text", "    Thanks @me", false],
  [
    "reference destination after prose",
    "Update\n[r]: https://example.org/@me\n[Open the review][r]",
    false,
  ],
  [
    "reference title after prose",
    'Update\n[r]: https://example.org "Address @me"\n[Open the review][r]',
    false,
  ],
  [
    "authored reference label after prose",
    "Update\n[r]: https://example.org\n[From @me][r]",
    true,
  ],
  [
    "reference definition after its label",
    "Update [Read][r]\n[r]: https://example.org/@me",
    false,
  ],
  [
    "a reference destination after a quote",
    "> Intro\n[r]: https://example.test/@me\n\n[Open][r]",
    false,
  ],
  [
    "a reference title after a quote",
    '> Intro\n[r]: https://example.test "Address @me"\n\n[Open][r]',
    false,
  ],
  [
    "a reference label with a mention after a quote",
    "> Intro\n[r]: https://example.test\n\n[Open @me][r]",
    true,
  ],
  [
    "indented text continues a quote paragraph",
    "> Intro\n    Thanks @me",
    true,
  ],
  [
    "indented code after a quote and blank line",
    "> Intro\n\n    Thanks @me",
    false,
  ],
  [
    "indented task syntax after an empty quote remains code",
    "- Quote from review\n  > Meeting notes\n>\n    - [ ] Ask @me.",
    false,
  ],
  [
    "reference syntax inside quoted prose remains visible",
    "> Update\n> [r]: https://example.org/@me\n> [Read][r]",
    true,
  ],
  [
    "reference definition in listed prose",
    "- Update\n  [r]: https://example.org/@me\n  [Read][r]",
    false,
  ],
  [
    "an unmatched parenthesis in a reference destination remains hidden",
    "Update\n[r]: https://example.org/@me)\n[Read][r]",
    false,
  ],
  [
    "a quoted line below a definition remains visible",
    'Update\n[r]: <https://example.org>\n   "Address @me"\n[Read][r]',
    true,
  ],
  [
    "a reference after a table hides the destination",
    "| Status |\n| --- |\n| Ready |\n[r]: https://example.org/@me\n[Open][r]",
    false,
  ],
  [
    "a reference after a table preserves an authored label",
    "| Status |\n| --- |\n| Ready |\n[r]: https://example.org\n[@me][r]",
    true,
  ],
  [
    "a reference after a table hides its title",
    '| Status |\n| --- |\n| Ready |\n[r]: https://example.org "Address @me"\n[Open][r]',
    false,
  ],
  [
    "a tab after the colon in a real reference definition",
    "[r]:\thttps://example.org/@me\n\n[Open][r]",
    false,
  ],
  [
    "a tab after the destination in a real reference definition",
    "[r]: https://example.org/@me\t\n\n[Open][r]",
    false,
  ],
  [
    "indented code immediately after a paragraph",
    "Update\n    [r]: https://example.org/@me\n[Open][r]",
    false,
  ],
  [
    "a definition inside a closed literal HTML block stays text",
    "<div>\n[r]: https://example.org/@me\n[Open][r]\n</div>",
    true,
  ],
  [
    "a definition between inline HTML tags is still a definition",
    "<span>\n[r]: https://example.org/@me\n[Open][r]\n</span>",
    false,
  ],
  ["image alt", "![hello @me](https://example.org/test.png)", true],
  ["encoded handle in image alt", "![&#64;me](image.png)", false],
  ["encoded key in image alt", "![&#x73;park](image.png)", false],
  ["encoded link label in image alt", "![p [&#64;me](u)](image.png)", false],
  ["literal handle beside an entity in image alt", "![&#64;you @me](i)", true],
  ["image URL", "![test](https://example.org/@me)", false],
  [
    "link destination inside image alt",
    "![Release [details](https://example.org/@me)](https://example.org/chart.png)",
    false,
  ],
  [
    "visible link label inside image alt",
    "![Release [@me](https://example.org)](https://example.org/chart.png)",
    true,
  ],
  [
    "shortcode remains literal in image alt",
    "![status :spark:](https://example.org/chart.png)",
    true,
  ],
  [
    "inline code inside image alt",
    "![Release `@me`](https://example.org/chart.png)",
    false,
  ],
  [
    "inline code in a nested link label inside image alt",
    "![Release [`@me`](https://example.org)](https://example.org/chart.png)",
    false,
  ],
  [
    "visible mention beside inline code inside image alt",
    "![Release `@other` for @me](https://example.org/chart.png)",
    true,
  ],
  ["first name, right case", "Robin", true],
  ["first name, wrong case", "robin", false],
  ["Cyrillic, no delimiters", "снегопад", true],
  ["emoji shortcode", ":spark:", false],
  ["formatted text", "**spark**", true],
  ["group reference", "@aurora", true],
  ["channel default", "@all", true],
  ["adjacent shortcode", "x :spark:y", true],
  ["escaped shortcode displayed as text", String.raw`\:spark:`, true],
  ["visible autolink", "<https://example.org/@me>", true],
  ["encoded handle", "&#64;me", false],
  ["name outside the recipient's groups", "@other-group", false],
  ["quoted handle", "> @me", true],
  ["handle in a task list", "- [x] @me", true],
  ["handle in additional table cell", "| A |\n| --- |\n| x | @me |", true],
  ["code in a table cell", "| A |\n| --- |\n| `@me` |", false],
])("matches the visible body for %s", (_label, message, expected) => {
  expect(
    hasExplicitGroupMessageMention({ message, props: {} }, keys, false),
  ).toBe(expected);
});

test.each([
  ["destination", "[r]: https://example.org/@me", "Open", false],
  ["title", '[r]: https://example.org "Address @me"', "Open", false],
  ["label", "[r]: https://example.org", "Open @me", true],
])(
  "uses only the visible reference %s after a table and before a blank line",
  (_label, definition, label, expected) => {
    const text = `| Status |\n| --- |\n| Ready |\n${definition}\n\n[${label}][r]`;
    const body = { message: text, props: {} };
    const card = {
      message: "",
      props: { attachments: [{ fields: [{ value: text }] }] },
    };
    expect(
      [body, card].map((post) =>
        hasExplicitGroupMessageMention(post, keys, false),
      ),
    ).toEqual([expected, expected]);
  },
);

test("the effective mass-mention rule filters only channel-wide keys", () => {
  expect(
    hasExplicitGroupMessageMention({ message: "@ALL", props: {} }, keys, true),
  ).toBe(false);
  expect(
    hasExplicitGroupMessageMention(
      { message: "@all and @aurora", props: {} },
      keys,
      true,
    ),
  ).toBe(true);
  expect(
    hasExplicitGroupMessageMention({ message: "@me", props: {} }, [], false),
  ).toBe(false);
});

test.each([
  [{ pretext: "@me" }, true],
  [{ title: "@me" }, true],
  [{ text: "**@me**" }, true],
  [{ fields: [{ title: "@me", value: "something" }] }, true],
  [{ fields: [{ value: "@me" }] }, true],
  [{ footer: "@me" }, true],
  [{ fallback: "@me" }, false],
  [{ author_name: "@me" }, false],
  [{ fields: [{ value: "`@me`" }] }, false],
  [{ text: "Note\n[r]: https://example.org/@me\n[Read][r]" }, false],
  [
    {
      text: "[read](https://example.org/@me)",
      image_url: "https://example.org/@me/spark.png",
      actions: [
        { name: "@me", integration: { url: "https://example.org/@me" } },
      ],
    },
    false,
  ],
])(
  "selects only authored integration-card notification text",
  (card, expected) => {
    const post = { message: "", props: { attachments: [card] } };
    expect(hasExplicitGroupMessageMention(post, keys, false)).toBe(expected);
  },
);

test("uses the authored field type even if numeric values can be displayed", () => {
  const receiving = [{ key: "123" }];
  const post = (value: string | number) => ({
    message: "",
    props: { attachments: [{ fields: [{ value }] }] },
  });
  expect(hasExplicitGroupMessageMention(post(123), receiving, false)).toBe(
    false,
  );
  expect(hasExplicitGroupMessageMention(post("123"), receiving, false)).toBe(
    true,
  );
});

test("an unfinished code block in the body cannot consume a standalone card field", () => {
  expect(
    hasExplicitGroupMessageMention(
      {
        message: "```\n@me only in code",
        props: { attachments: [{ fields: [{ value: "Separate @me field" }] }] },
      },
      keys,
      false,
    ),
  ).toBe(true);
  expect(
    hasExplicitGroupMessageMention(
      { message: "```\n@me only in code", props: { attachments: [] } },
      keys,
      false,
    ),
  ).toBe(false);
});

test("preserves text around malformed card entries and treats mention keys literally", () => {
  const post = {
    message: "Read the counters",
    props: {
      attachments: [
        null,
        17,
        { fields: [null, { value: ["@me"] }] },
        { title: "Build +aa" },
      ],
    },
  };
  expect(hasExplicitGroupMessageMention(post, keys, false)).toBe(false);
  expect(hasExplicitGroupMessageMention(post, [{ key: "+aa" }], false)).toBe(
    true,
  );
  expect(hasExplicitGroupMessageMention(post, [{ key: ".*" }], false)).toBe(
    false,
  );
});

test.each([
  ["lowercase checked marker", "- [x] Build complete", "x", true, true],
  ["uppercase checked marker", "- [X] Build complete", "X", true, true],
  ["case-sensitive mismatch", "- [X] Build complete", "x", true, false],
  ["case-insensitive marker", "- [X] Build complete", "x", false, true],
  ["unchecked marker", "- [ ] Build complete", "x", true, false],
  ["keyword in unchecked task", "- [ ] Build x complete", "x", true, true],
  ["nested marker", "1. Parent\n   - [x] Build complete", "x", true, true],
])(
  "preserves the authored task-list key for %s",
  (_label, message, key, caseSensitive, expected) => {
    expect(
      hasExplicitGroupMessageMention(
        { message, props: {} },
        [{ key, caseSensitive }],
        false,
      ),
    ).toBe(expected);
  },
);

test.each([
  ["standalone tag", "<span>", "read", false],
  ["standalone multiline tag", '<span\n title="example">', "read", false],
  ["adjacent tags", "<span><em>", "read", false],
  ["literal HTML attribute", '<span title="@me">', "read", true],
  ["literal reference label", "<span>", "@me", true],
  ["code in the reference label", "<span>", "`@me`", false],
])(
  "excludes a reference destination after %s",
  (_label, opening, label, expected) => {
    const message = `${opening}  \n[review]: https://example.org/@me "Address @me"\n[${label}][review]\n</span>`;
    expect(
      hasExplicitGroupMessageMention(
        { message, props: {} },
        [{ key: "@me" }],
        false,
      ),
    ).toBe(expected);
  },
);

test.each([
  ["backtick fence after prose", "Build notes\n```\n@me", false],
  ["tilde fence with language after prose", "Build notes\n~~~text\n@me", false],
  ["quote with a fence", "> Build notes\n> ```\n> @me", false],
  [
    "parenthesis ordered item with tilde code",
    "1) Notes\n    ~~~text\n    @me\n    ~~~",
    false,
  ],
  [
    "parenthesis ordered item with backtick code",
    "1) Notes\n    ```text\n    @me\n```",
    false,
  ],
  [
    "parenthesis first item interrupts a paragraph",
    "Meeting\n1) Notes\n    ~~~text\n    @me\n    ~~~",
    false,
  ],
  [
    "parenthesis nonfirst item leaves a paragraph intact",
    "Meeting\n2) Notes\n    ~~~text\n    @me\n    ~~~",
    true,
  ],
  [
    "parenthesis nonfirst item at start",
    "2) Notes\n    ~~~text\n    @me\n    ~~~",
    false,
  ],
  [
    "an empty parenthesis ordered item still owns its nested fence",
    "1)\n    ~~~text\n    @me\n    ~~~",
    false,
  ],
  [
    "an underindented tilde continues a wider ordered item as text",
    "10)  Notes\n    ~~~text\n    @me\n    ~~~",
    true,
  ],
  [
    "an indented continuation without a blank line remains list text",
    "- Notes\n      ~~~text\n      @me\n      ~~~",
    true,
  ],
  [
    "a blank line before the same indented text allows real code",
    "- Notes\n\n      ~~~text\n      @me\n      ~~~",
    false,
  ],
  [
    "indented code following HTML with a list marker",
    "<div>\n- Example\n\n    @me",
    false,
  ],
  [
    "visible mention following code after HTML",
    "<div>\n- Example\n\n    code\n\nHello @me",
    true,
  ],
  [
    "visible continuation of a list starting at two after prose",
    "Release notes\n2. Follow-up\n\n    @me",
    true,
  ],
  [
    "visible mention after an ordered marker and indented code",
    "Release notes\n2. Follow-up\n\n    code\n\nHello @me",
    true,
  ],
  ["fence after a tab-separated bullet", "-\tNotes\n~~~\n@me", false],
  ["tab continuation after a blank list line", "- Notes\n\n\t@me", true],
  [
    "visible tab-separated reference in a list",
    "- [r]:\t/x/@me\n\n[Read][r]",
    true,
  ],
  [
    "code nested in a quote after HTML",
    "<div>\n\n> ~~~\n> @me\n> ~~~\n\n</div>",
    false,
  ],
  [
    "tab-separated definition after prose",
    "Update\n[r]:\thttps://example.test/@me\n\n[Read][r]",
    false,
  ],
  [
    "tab-separated definition after quote",
    "> Update\n[r]:\thttps://example.test/@me\n\n[Read][r]",
    false,
  ],
  [
    "tab-separated definition with mentioned label",
    "Update\n[r]:\thttps://example.test/\n\n[@me][r]",
    true,
  ],
  ["tab-separated standalone definition", "[r]:\t/x/@me\n\n[Read][r]", false],
  ["code after the end of literal HTML", "<div>\n\n    @me\n</div>", false],
  ["unfinished fence after literal HTML", "<div>\n\n~~~\n@me\n</div>", false],
  ["tab padding after a bullet", "- \t@me", true],
  ["an indented code line", "\t@me", false],
  ["the first word of a nested list", "1) Intro\n   - @me", true],
  ["ordinary lazy quote remains searchable", "> Notes\n@me", true],
  ["prose after unclosed quoted backticks", "> ```text\n> sample\n@me", true],
  ["prose after unclosed quoted tildes", "> ~~~text\n> sample\n@me", true],
  [
    "prose outside a nested quote with unclosed code",
    "> > ```text\n> > sample\n> @me",
    true,
  ],
  ["marked quoted code is excluded", "> > ```text\n> > @me", false],
  ["indented code after a bare quote", "> >\nUpdate\n>\n    @me", false],
  [
    "reference-like text in a reparsed quoted list continuation",
    "> - Review notes\n> [r]: /tasks/@me\ncontinued",
    true,
  ],
  [
    "a standalone quoted reference remains invisible",
    "> Notes\n>\n> [r]: /tasks/@me\n> [Read][r]",
    false,
  ],
  [
    "indented code after a table separated from prose by an empty quote",
    "Notes\n>\nStatus | Owner\n--- | ---\n    @me",
    false,
  ],
  [
    "two empty quoted lines still separate prose from a table and later code",
    "Notes\n>\n>\nStatus | Owner\n--- | ---\nQueue | Reader\n    @me",
    false,
  ],
  [
    "a visible table row still notifies after an empty quote",
    "Notes\n>\nStatus | Owner\n--- | ---\nQueue | @me",
    true,
  ],
  [
    "reference-like text in a list continuation",
    "- Update\n  [r]:\n  >\n[r]: jobs/@me",
    true,
  ],
  [
    "an actual quote ends the list before a relative reference",
    "- Update\n  [r]:\n>\n[r]: jobs/@me",
    false,
  ],
  [
    "list fence retains lazy text shown as its code",
    "> - Notes\n>   ```text\n>   sample\n@me",
    false,
  ],
  [
    "definition after quoted code stays hidden",
    "> ```text\n> sample\n[r]: /jobs/@me",
    false,
  ],
  ["list item with a fence", "- Build notes\n  ```\n  @me", false],
  ["one more space prevents a fence", "Build notes\n    ```\n    @me", true],
  [
    "invalid backtick info is not a fence",
    "Build notes\n```bad`info\n@me",
    true,
  ],
  [
    "prose after a closed fence still notifies",
    "Build notes\n```\n@other\n```\n@me",
    true,
  ],
  [
    "independent reference after a table",
    "Status | Owner\n--- | ---\n[r]: /jobs/@me",
    false,
  ],
  [
    "authored pipe in reference-like row",
    "Status | Owner\n--- | ---\n[r]: /jobs|@me",
    true,
  ],
  [
    "explicit trailing pipe in reference-like row",
    "Status | Owner\n--- | ---\n[r]: /jobs/@me|",
    true,
  ],
  [
    "escaped pipe displayed in an authored table cell",
    "Status | Owner\n--- | ---\n[r]: /jobs\\|@me",
    true,
  ],
  [
    "even slash count exposes a table delimiter",
    "Status | Owner\n--- | ---\n[r]: /jobs\\\\|@me",
    true,
  ],
  [
    "authored table rows retain precedence inside a list",
    "- Status | Owner\n  --- | ---\n  [r]: /jobs|@me",
    true,
  ],
  [
    "standalone reference after a list table stays hidden",
    "- Status | Owner\n  --- | ---\n  [r]: /jobs/@me",
    false,
  ],
  [
    "otherwise valid standalone reference with a pipe in its destination",
    "[r]: /jobs|@me\n[Read][r]",
    false,
  ],
  [
    "a table after list prose retains consecutive authored rows",
    "- Notes\n  Status | Owner\n  --- | ---\n  [r]: /jobs|someone\n  [s]: /docs|@me",
    true,
  ],
  [
    "next standalone definition still keeps the original indented code",
    '- Status | Owner\n  --- | ---\n  [r]: /jobs|someone\n  [s]: /docs\n     "Address @me"\n  [Read][s]',
    false,
  ],
  [
    "a definition-like line cannot split code inside a list",
    "- Build notes\n  ```text\n  [r]: /jobs\n  Address @me",
    false,
  ],
  [
    "a standalone definition with a pipe in a list keeps following code hidden",
    '- Build notes\n  [r]: /jobs|docs\n     "Address @me"\n  [Read][r]',
    false,
  ],
  [
    "blank line ends a table before a reference",
    "Status | Owner\n--- | ---\n\n[r]: /jobs|@me",
    false,
  ],
])(
  "recognizes the visible block in the body and card field for %s",
  (_label, message, expected) => {
    const body = { message, props: {} };
    const card = {
      message: "",
      props: { attachments: [{ fields: [{ value: message }] }] },
    };
    expect(
      [body, card].map((post) =>
        hasExplicitGroupMessageMention(post, keys, false),
      ),
    ).toEqual([expected, expected]);
  },
);
