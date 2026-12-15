import type {
  PublishedBlock,
  PublishedInline,
} from "./published-post-document.ts";

type InlineToken = Extract<
  PublishedInline,
  { kind: "emoji" | "mention" | "hashtag" }
>;
type Style = "code" | "emphasis" | "strong" | "strike";
type Run = {
  text: string;
  start: number;
  styles: readonly Style[];
  token?: InlineToken;
  link?: Extract<PublishedInline, { kind: "linkLabel" }>;
};
export type CompactPostText = { text: string; runs: readonly Run[] };
const plain: readonly Style[] = [];
type ExcerptOptions = {
  mentions?: "resolve" | "literal";
  includeTableCells?: boolean;
  includeTaskMarkers?: boolean;
  boldHeadings?: boolean;
  textEmoticons?: boolean;
};

/** Flatten blocks while keeping authored styles and the source offsets of inline tokens. */
export function compactPostText(
  document: readonly PublishedBlock[],
  {
    mentions = "resolve",
    includeTableCells = true,
    includeTaskMarkers = false,
    boldHeadings = false,
    textEmoticons,
  }: ExcerptOptions = {},
): CompactPostText {
  const runs: Run[] = [];
  let length = 0;
  let pendingSpace: Run | undefined;
  let link: Run["link"];

  function separate(owner?: Run["link"]) {
    // Keep the link of the first space when collapsing consecutive whitespace.
    if (length)
      pendingSpace ??= { text: " ", start: length, styles: plain, link: owner };
  }

  function write(
    source: string,
    styles: readonly Style[],
    token?: InlineToken,
  ) {
    const normalized = source.replace(/\s+/gu, " ");
    const text = normalized.trim();
    if (normalized.startsWith(" ")) separate(link);
    if (!text) return;
    if (pendingSpace) {
      runs.push(pendingSpace);
      length++;
      pendingSpace = undefined;
    }
    runs.push({ text, start: length, styles, token, link });
    length += text.length;
    if (normalized.endsWith(" ")) separate(link);
  }

  function readInlines(nodes: readonly PublishedInline[], styles = plain) {
    for (const node of nodes) {
      switch (node.kind) {
        case "text":
        case "imageDescription":
          write(node.text, styles);
          break;
        case "hashtag":
          write(node.text, styles, node);
          break;
        case "emoji":
          if (
            node.emoticon &&
            (textEmoticons === false ||
              (textEmoticons === true && node.quoteSource))
          )
            write(node.text, styles);
          // Search uses offsets from the text that the reader will see.
          else if (
            node.emoticon &&
            textEmoticons === true &&
            node.text.startsWith("\\")
          )
            write(node.text.slice(1), styles);
          else write(node.text, styles, node);
          break;
        case "mention":
          write(node.text, styles, mentions === "resolve" ? node : undefined);
          break;
        case "formula":
        case "code":
          write(node.text, [...styles, "code"]);
          break;
        case "lineBreak":
          separate(link);
          break;
        case "linkLabel": {
          const start = length;
          const outerLink = link;
          link ??= node;
          readInlines(node.children, styles);
          // A whitespace-only label leaves a separator without a focusable link.
          if (length === start && pendingSpace?.link === node)
            pendingSpace.link = undefined;
          link = outerLink;
          break;
        }
        default:
          readInlines(node.children, [...styles, node.kind]);
      }
    }
  }

  function readBlocks(blocks: readonly PublishedBlock[]) {
    for (const block of blocks) {
      switch (block.kind) {
        case "paragraph":
          readInlines(block.children);
          break;
        case "heading":
          readInlines(block.children, boldHeadings ? ["strong"] : plain);
          break;
        case "quote":
          readBlocks(block.blocks);
          break;
        case "codeBlock":
          write(block.text, ["code"]);
          break;
        case "literal":
          write(block.text, plain);
          break;
        case "table":
          if (includeTableCells) {
            for (const row of [block.header, ...block.rows]) {
              for (const cell of row) {
                readInlines(cell);
                separate();
              }
            }
          }
          break;
        case "list":
          for (const item of block.items) {
            if (includeTaskMarkers && item.taskMarker)
              write(`${item.taskMarker} `, plain);
            readBlocks(item.blocks);
          }
          break;
      }
      separate();
    }
  }

  readBlocks(document);
  return { text: runs.map(({ text }) => text).join(""), runs };
}

/** A single line of plain text for a published post that has already been parsed. */
export function publishedPostExcerpt(
  document: readonly PublishedBlock[],
  options?: ExcerptOptions,
): string {
  return compactPostText(document, options).text;
}

/** Find the first run whose end is beyond a text offset. */
function compactTextRun({ runs }: CompactPostText, offset: number) {
  let from = 0;
  let to = runs.length;
  while (from < to) {
    const index = Math.floor((from + to) / 2);
    const { start, text } = runs[index];
    if (start + text.length <= offset) from = index + 1;
    else to = index;
  }
  return from;
}

export function* compactTextRange(
  content: CompactPostText,
  start: number,
  end: number,
) {
  const { runs } = content;
  for (
    let index = compactTextRun(content, start);
    index < runs.length;
    index++
  ) {
    const run = runs[index];
    if (run.start >= end) break;
    const text = run.text.slice(
      Math.max(0, start - run.start),
      end - run.start,
    );
    yield {
      ...run,
      text,
      token:
        run.token?.kind === "hashtag" || text.length === run.text.length
          ? run.token
          : undefined,
    };
  }
}

export function inlineTokenAtCompactBoundary(
  projection: CompactPostText,
  offset: number,
) {
  const run = projection.runs[compactTextRun(projection, offset)];
  return run?.token && run.start < offset ? run : undefined;
}
