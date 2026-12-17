// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { hasExplicitGroupMessageMention } from "../mattermost/explicit-group-message-mentions.ts";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { PublishedPostCards } from "./PublishedPostCards.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { PublishedReaderWindow } from "./PublishedReaderWindow.tsx";

function Reader({ children }: { children: React.ReactNode }) {
  return (
    <PublishedReaderWindow value={{ limit: 3, open: vi.fn() }}>
      {children}
    </PublishedReaderWindow>
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([
  [
    "a sibling whose three-digit number changes its fence indentation",
    "1. Parent\n   ~~~\n   sample\n100. Next @me\n       ~~~js\n     code\n     ~~~",
    false,
  ],
  [
    "a detached closer after a separate indented example",
    "1. Parent\n  ~~~text\n  example\n\n\n    sample\n~~~\n2. Next @me",
    false,
  ],
  [
    "a complete code block after a separate indented example",
    "1. Parent\n  ~~~text\n  example\n\n\n    sample\n~~~\n@me\n~~~",
    true,
  ],
  [
    "indented quote marker on the closing line of nested code",
    "1. Parent\n  > > ~~~text\n    @me\n  >  > ~~~\n2. Next",
    true,
  ],
  [
    "a visible child after an underlined second item",
    "1. A\n2. B\n  ---\n    - @me",
    false,
  ],
  [
    "reference-shaped code after an ordered item",
    "1. Parent\n    [r]: /x/@me",
    true,
  ],
  [
    "an indented bullet directly below a setext heading",
    "1. Parent\n  ==\n    - @me",
    true,
  ],
  [
    "a sibling with a tab delimiter",
    "1. Parent\n   ~~~\n   sample\n2.\tNext @me\n   ~~~js\n   code\n   ~~~",
    false,
  ],
  [
    "a parenthesized sibling",
    "1. Parent\n   ~~~\n   sample\n2) Next @me\n   ~~~js\n   code\n   ~~~",
    false,
  ],
  [
    "a short equals underline before code",
    "1.    Parent\n  ===\n\n    @me",
    true,
  ],
  [
    "prose after an unmatched fence and a short line",
    "1. Parent\n   ~~~\n  sample\n@me",
    false,
  ],
  [
    "an unindented line of unfinished code before a blank",
    "1. Parent\n ~~~js\n@me\n\n~~~js\n2. Next",
    true,
  ],
  [
    "a reference inside a fence with an outdented closer",
    "1. Item\n  ~~~text\n  example\n  [r]: /tasks\n  @me\n~~~",
    true,
  ],
  [
    "indented code after two blank lines and an open list fence",
    "1. Parent\n ~~~text\n sample\n\n\n    ~~~\n    @me",
    true,
  ],
  [
    "an extra space before a quoted closing delimiter",
    "1. Parent\n  > ~~~text\n    @me\n  >  ~~~\n2. Next",
    true,
  ],
  [
    "a sibling with its own code language",
    "1. Parent\n   ~~~\n   sample\n2. Next @me\n   ~~~js\n   x\n   ~~~",
    false,
  ],
  [
    "a short-indented code line after a blank and before an outdented closer",
    "1. Parent\n  ~~~\n  sample\n\n  more\n~~~\n2. Next @me",
    false,
  ],
  [
    "a separate code block after a blank line and unclosed list code",
    "1. Parent\n   ~~~\n   sample\n\n~~~\n@me\n~~~",
    true,
  ],
  [
    "code owned by the next numbered sibling",
    "1. Parent\n   ~~~\n   sample\n2. Next\n   ~~~\n   @me\n   ~~~",
    true,
  ],
  [
    "partially quoted code two levels deep in a list",
    "1. Parent\n  > > ~~~text\n  > @me\n  > > ~~~\n2. Next",
    true,
  ],
  [
    "a separate code block after short-indented text",
    "1. Parent\n   ~~~\n   sample\n\n  Aside\n\n~~~\n@me\n~~~",
    true,
  ],
  [
    "a separate code block after unindented prose and an open list fence",
    "1. Parent\n   ~~~\n   sample\n\n@me\n\n~~~\nseparate\n~~~",
    false,
  ],
  [
    "an indented tilde line after blank lines inside unclosed backticks",
    "1. Parent\n   ```\n   sample\n\n\n   ~~~\n@me",
    false,
  ],
  [
    "a lazy code line in a short-indented quoted fence",
    "1. Parent\n  > ~~~text\n    @me\n  > ~~~\n2. Next",
    true,
  ],
  [
    "an explicit code line in a short-indented quoted fence",
    "1. Parent\n  > ~~~text\n  > @me\n  > ~~~\n2. Next",
    true,
  ],
  [
    "a matching closer beyond a heading-like line and blank inside code",
    "10. Test\n ~~~txt\n example\n# Title\n @me\n\n~~~\nok",
    true,
  ],
  [
    "a literal unindented bullet inside matching fences",
    "1. Item\n  ~~~text\n- @me\n  ~~~",
    true,
  ],
  [
    "visible text after an unclosed fence in a list",
    "1. Parent\n   ~~~\n   sample\n\n@me",
    false,
  ],
  [
    "indented code after a short-indented separator",
    "1. Parent\n  ---\n    @me",
    true,
  ],
  [
    "outdented closer after two blank lines in list code",
    "1. Item\n  ~~~text\n  example\n\n\n~~~\n@me",
    false,
  ],
  [
    "outdented backticks inside a tilde fence",
    "1. Item\n  ~~~text\n  example\n```\n  ~~~\n@me",
    false,
  ],
  [
    "outdented heading inside a backtick fence",
    "1. Item\n  ```text\n# @me\n  ```",
    true,
  ],
  [
    "visible mention after an outdented closing fence",
    "1. Item\n  ~~~text\n  example\n~~~\n@me",
    false,
  ],
  [
    "a reference inside fenced code indented four spaces",
    "10. Notes\n    ~~~\n    [r]: /tasks/@me\n    ~~~\n11. Next",
    true,
  ],
  [
    "a literal bullet after two blank lines in a fence",
    "- Example\n  ~~~text\n  sample\n\n\n  - @me\n  ~~~\n- Next",
    true,
  ],
  [
    "indented code starting with a reference after a quoted list",
    "> 1.    Parent\n>     [ref]: https://example.test/@me\n>     Plain",
    true,
  ],
  [
    "visible mention under a quoted list starting at ten after prose",
    "> Release notes\n> 10. Follow-up\n> \n>     @me",
    false,
  ],
  [
    "code under a quoted list starting at ten after prose",
    "> Release notes\n> 10. Follow-up\n>     ~~~text\n>     @me\n>     ~~~",
    true,
  ],
  [
    "short indented code under a numbered item",
    "10. Notes\n  ~~~text\n  @me\n  ~~~",
    true,
  ],
  ["short indented task with a mention", "4. Notes\n  - [x] @me", false],
  [
    "numbered list immediately following prose",
    "Release notes\n2. Follow-up\n\n    @me",
    false,
  ],
  ["ordered-list code", "1) Notes\n    ~~~text\n    @me\n    ~~~", true],
  [
    "ordered-list continuation",
    "10)  Notes\n    ~~~text\n    @me\n    ~~~",
    false,
  ],
  ["unordered-list continuation", "- Notes\n      ~~~text\n      @me", false],
  ["bare quote followed by indented code", ">\n    @me", true],
  ["ordinary lazy quote", "> Notes\n    @me", false],
  [
    "table-shaped lines continuing an open paragraph",
    "Notes\nA | B\n--- | ---\n    @me",
    false,
  ],
  [
    "a table after prose with a visible cell",
    "Notes\nA | B\n--- | ---\nC | @me",
    false,
  ],
  [
    "an unfinished fence displayed literally in an HTML block",
    "<div>\n~~~text\n@me",
    false,
  ],
  ["an unfinished fence after ordinary prose", "Notes\n~~~text\n@me", true],
  [
    "a bare marker after a nested quote",
    "- Update\n  > Notes\n>\n    Please ask @me.",
    true,
  ],
  [
    "an unfinished fence inside a literal HTML list block",
    "- <div>\n  ~~~text\n  @me",
    false,
  ],
  ["a quote fence printed inside literal HTML", "<div>\n> ~~~\n> @me", false],
  ["a list fence printed inside literal HTML", "<div>\n- ~~~\n  @me", false],
  [
    "reference syntax printed inside literal HTML",
    "<div>\n> [r]: /jobs/@me",
    false,
  ],
  [
    "reference syntax in nested quote and list markers inside literal HTML",
    "<section>\n- > [r]: /jobs/@me",
    false,
  ],
  ["code after a quoted HTML tag", "> <div>\n    @me", true],
  ["prose after a quoted HTML tag", "> <div>\n@me", false],
  [
    "a fence in a quote inside a list printed inside literal HTML",
    "<div>\n- > ```text\n  > @me",
    false,
  ],
  ["a real tilde fence in a quote", "> ~~~\n> @me", true],
  ["a real tilde fence in a list", "- ~~~\n  @me", true],
  ["a real fence in a quote inside a list", "- > ```text\n  > @me", true],
  [
    "a multiline address displayed inside ordinary list text",
    "- Notes\n  [r]:\n    https://example.test/@me\n\n  [Read][r]",
    false,
  ],
  ["code inside a quote", "> ```text\n> @me", true],
  ["prose outside a quote", "> ```text\n> sample\n@me", false],
  [
    "two blank lines inside a tilde fence",
    "- Example\n  ~~~text\n  sample\n\n\n  @me\n  ~~~",
    true,
  ],
  [
    "prose after a backtick fence containing two blank lines",
    "- Example\n  ```text\n  sample\n\n\n  other\n  ```\n\nAsk @me",
    false,
  ],
  [
    "an address displayed in a lazy quote continuation",
    "> [r]:\n  https://example.test/@me\n\n[Read][r]",
    false,
  ],
  [
    "reference syntax displayed after a nested quote",
    "> > Intro\n> [r]: https://example.test/@me\n\n[Read][r]",
    false,
  ],
  [
    "a standalone reference after a table nested in a quoted list",
    "> - Status | Owner\n>   --- | ---\n>   Ready | First\n>   [r]: /jobs/@me",
    "hidden",
  ],
])("matches the published boundary in %s", (_name, message, isCode) => {
  const field = { value: message, short: false };
  const card = { fields: [field] };
  const body = render(
    <PublishedPostBody message={message} locale="en" authorName="Example" />,
    { wrapper: Reader },
  );
  const attachment = render(
    <PublishedPostCards cards={[card]} locale="en" authorName="Example" />,
    { wrapper: Reader },
  );
  for (const { container } of [body, attachment]) {
    expect(container.textContent?.includes("@me")).toBe(isCode !== "hidden");
    const code = Array.from(
      container.querySelectorAll("pre code, .post-code-preview code"),
    ).some((block) => block.textContent.includes("@me"));
    expect(code).toBe(isCode === true);
  }
  const keys = [{ key: "@me" }];
  expect(
    hasExplicitGroupMessageMention({ message, props: {} }, keys, false),
  ).toBe(!isCode);
  expect(
    hasExplicitGroupMessageMention(
      { message: "", props: { attachments: [card] } },
      keys,
      false,
    ),
  ).toBe(!isCode);
});

test.each(["multiline", "quoted multiline", "quoted one line"])(
  "a %s reference checks the label in both surfaces",
  (kind) => {
    const destination = "https://example.test/@me";
    const definition = `[r]:\n  ${destination}\n\n[Read][r]`;
    const message =
      kind === "quoted one line"
        ? `> [r]: ${destination}\n>\n> [Read][r]`
        : kind === "quoted multiline"
          ? definition
              .split("\n")
              .map((line) => `> ${line}`)
              .join("\n")
          : definition;
    const card = { fields: [{ value: message, short: false }] };
    const { container } = render(
      <PublishedLinkNavigation
        value={{ serverUrl: "https://example.test/", open: vi.fn() }}
      >
        <PublishedPostBody
          message={message}
          locale="en"
          authorName="Reporter"
        />
        <PublishedPostCards cards={[card]} locale="en" authorName="Reporter" />
      </PublishedLinkNavigation>,
    );
    const links = Array.from(container.querySelectorAll("a"));
    expect(links.map((link) => [link.textContent, link.href])).toEqual([
      ["Read", destination],
      ["Read", destination],
    ]);
    expect(container.textContent).toBe("ReadRead");
    const keys = [{ key: "@me" }];
    for (const text of [message, message.replace("[Read]", "[Read @me]")]) {
      const matchingCard = { fields: [{ value: text, short: false }] };
      const expected = text !== message;
      expect(
        hasExplicitGroupMessageMention(
          { message: text, props: {} },
          keys,
          false,
        ),
      ).toBe(expected);
      expect(
        hasExplicitGroupMessageMention(
          { message: "", props: { attachments: [matchingCard] } },
          keys,
          false,
        ),
      ).toBe(expected);
    }
  },
);
