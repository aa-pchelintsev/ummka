import { decodeHTMLStrict } from "entities/decode";
import {
  Hooks,
  Lexer,
  type Links,
  type MarkedToken,
  type Token,
  Tokenizer,
  type Tokens,
} from "marked";
import { notificationBlockRules } from "../../vendor/mattermost-marked/block-rules.ts";

import { headingInlineRules } from "../../vendor/mattermost-marked/heading-inline-rules.ts";

// The pinned lexer expands tabs before applying space-delimited definition
// grammar. Keep tabs intact for list indentation and consume the original span.
const notificationDefinitionRule = new RegExp(
  notificationBlockRules.def.source
    .replaceAll(" *", "[ \\t]*")
    .replaceAll(" +", "[ \\t]+"),
);

// These two pinned block rules embed the same definition rule as a lookahead.
function withDefinitionBoundary(rule: RegExp) {
  return new RegExp(
    rule.source.replaceAll(notificationBlockRules.def.source.slice(1), () =>
      notificationDefinitionRule.source.slice(1),
    ),
  );
}
const notificationParagraph = withDefinitionBoundary(
  notificationBlockRules.paragraph,
);
const notificationQuote = withDefinitionBoundary(
  notificationBlockRules.blockquote,
);

// WebApp 12 applies ASCII word boundaries to each Markdown text token.
export const emojiShortcodePattern = /(?<!\w):([\w+-]+):(?!\w)/gu;

export function withoutPostEmojiShortcodes(source: string) {
  return source.replace(emojiShortcodePattern, "");
}

// Mattermost preserves authored cells beyond the header. Marked's default table
// tokenizer discards those cells before exposing tokens to the application.
function cells(row: string) {
  const result: string[] = [];
  let start = 0;
  let slashes = 0;
  const append = (end: number) => {
    result.push(row.slice(start, end).trim().replace(/\\\|/gu, "|"));
  };
  for (let i = 0; i < row.length; i++) {
    if (row[i] === "\\") {
      slashes++;
      continue;
    }
    if (row[i] === "|" && slashes % 2 === 0) {
      if (start > 0 || row.slice(0, i).trim()) append(i);
      start = i + 1;
    }
    slashes = 0;
  }
  if (start === 0 || row.slice(start).trim()) append(row.length);
  return result;
}

function alignment(delimiter: string): Tokens.TableCell["align"] {
  if (delimiter.startsWith(":"))
    return delimiter.endsWith(":") ? "center" : "left";
  return delimiter.endsWith(":") ? "right" : null;
}

type TableBoundary = "line" | "line-or-end";
type PostMarkdownProjection = "channels" | "notification";

// The supported Mattermost clients share two table opening forms. Check each
// line separately so a long pipe-heavy heading cannot backtrack across lines.
function tableHeader(source: string, boundary: TableBoundary) {
  const headingEnd = source.indexOf("\n");
  if (headingEnd < 0) return;
  const heading = source.slice(0, headingEnd).replace(/^ */u, "");
  if (!heading.includes("|")) return;
  const delimiterEnd = source.indexOf("\n", headingEnd + 1);
  if (delimiterEnd < 0 && boundary === "line") return;
  const delimiter = source
    .slice(headingEnd + 1, delimiterEnd < 0 ? undefined : delimiterEnd)
    .replace(/^ */u, "");
  const leading = delimiter.startsWith("|");
  const valid = leading
    ? heading.startsWith("|") &&
      heading.length > 1 &&
      /^\| *[-:][-| :]*$/u.test(delimiter)
    : /^\S/u.test(heading) &&
      heading.includes("|", 1) &&
      /^[-:]+ *\|[-| :]*$/u.test(delimiter);
  if (valid)
    return {
      heading,
      delimiter,
      leading,
      end: delimiterEnd < 0 ? source.length : delimiterEnd + 1,
    };
}

const webAppListBullet = /^( *)(?:[*+-]|\d+\.) +/u;
const webAppQuoteLine = /^ *>[^\n]+/u;
const webAppDefinitionLabel = /^ *\[/u;
const webAppDefinitionDestination =
  /^\]: *<?(?:\w*?:(?:\/\/)?|\/|#)[^\s>]+>?(?: +["(][^\n]+[")])? *(?:\n+|$)/u;
// WebApp numbered items interrupt prose even when their only content is a
// sublist. Keep Marked's other paragraph boundaries, including HTML and fences.
const listInterruptsParagraph =
  /^ {0,3}(?:\d{1,10}\.[ \t]|(?:[*+-]|1\))[ \t]+[^ \t\n])/u;
const paragraph = new RegExp(
  Lexer.rules.block.normal.paragraph.source.replace(
    /^ {0,3}(?:[*+-]|1[.)])[ \t]+[^ \t\n]/u.source.slice(1),
    listInterruptsParagraph.source.slice(1),
  ),
);

function indentationWidth(body: string, marker = 0) {
  let spaces = 0;
  for (const character of body) {
    if (character === " ") spaces++;
    else if (character === "\t") spaces += 4 - ((marker + spaces) % 4);
    else break;
  }
  return spaces;
}

function listContentIndent(item: RegExpExecArray) {
  const marker = item[1].length;
  const body = item[2];
  if (!body?.trim()) return marker + 1;
  const spaces = indentationWidth(body, marker);
  return marker + (spaces > 4 ? 1 : spaces);
}

function lastBlock(tokens: Token[]): Token | undefined {
  const token = tokens.at(-1);
  if (token?.type === "list")
    return lastBlock((token as Tokens.List).items.at(-1)?.tokens ?? []);
  if (token?.type === "blockquote")
    return lastBlock((token as Tokens.Blockquote).tokens);
  return token;
}

function isEmptyBlock(token: Token): boolean {
  return (
    token.type === "space" ||
    (token.type === "blockquote" &&
      (token as Tokens.Blockquote).tokens.every(isEmptyBlock))
  );
}

function containsPublishedBoundary(
  tokens: readonly Token[],
  test: (token: MarkedToken, nested: boolean) => boolean,
  nested = false,
): boolean {
  return (tokens as readonly MarkedToken[]).some((token) => {
    if (test(token, nested)) return true;
    switch (token.type) {
      case "blockquote":
        return containsPublishedBoundary(token.tokens, test, true);
      case "list":
        return token.items.some((item) =>
          containsPublishedBoundary(item.tokens, test, true),
        );
      default:
        return false;
    }
  });
}

function doubleTildeStrike(
  source: string,
  lexer: Lexer,
  startsNextToken?: (source: string) => boolean,
  delimiters = source,
): Tokens.Del | undefined {
  const match = headingInlineRules.del.exec(delimiters);
  if (
    !match ||
    (startsNextToken && !startsNextToken(source.slice(match[0].length)))
  )
    return;
  const raw = source.slice(0, match[0].length);
  const text = raw.slice(2, -2);
  return { type: "del", raw, text, tokens: lexer.inlineTokens(text) };
}

// Start bare addresses only at word boundaries. Leave email and other
// inline syntax to Marked, including its escaped and balanced destinations.
const bareUrlStart =
  /(?:www\d{0,3}\.(?![\w.+-]+@)|[\p{L}\p{M}\d.。．｡-]+[.。．｡][\p{L}\p{M}]{2,4}\/)/u;
const bareWebStart = new RegExp("^" + bareUrlStart.source, "u");
const schemeStart = /[a-zA-Z][a-zA-Z\d+.-]*:(?=[/\p{L}\d%+])/u;
const fullWidthPunctuation =
  /[\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF5E\u3001\u3002\u300C-\u3011]/u;
// Only allow a complete number before prose. Never split off parameters.
const phone = new RegExp(
  String.raw`[Tt][Ee][Ll]:\+?\d+(?![\p{P}\p{S}]+\p{N})(?=$|[\s)\]«»“”‘’]|${fullWidthPunctuation.source}|[.,!?:;)"'\]_*~]+(?=\s|$))`,
  "u",
);

// Fullwidth punctuation ends prose links, except inside balanced groups
// or when a Unicode dot separates host labels. Leave final trimming to Marked.
function webCandidate(source: string) {
  const scheme = /^https?:\/\//iu.exec(source);
  if (!scheme && !bareWebStart.test(source)) return source;
  let authority = true;
  let query = false;
  const groups = { "(": 0, "[": 0, "{": 0 };
  for (let i = scheme?.[0].length ?? 0; i < source.length; i++) {
    const char = source[i];
    if (/[\s<]/u.test(char)) break;
    if (/[/?#]/u.test(char)) authority = false;
    if (char === "?" || char === "#") query = true;
    if (char === "(" || char === "[" || char === "{") groups[char]++;
    if (char === ")" && groups["("]) groups["("]--;
    if (char === "}" && groups["{"]) groups["{"]--;
    if (char === "]") {
      if (groups["["]) groups["["]--;
      else if (!source[i + 1] || /[\s<>?!.,:;'"”»)]/u.test(source[i + 1]))
        return source.slice(0, i);
    }
    if (
      query ||
      groups["("] ||
      groups["["] ||
      groups["{"] ||
      !fullWidthPunctuation.test(char)
    )
      continue;
    if (authority && /[。．]/u.test(char)) continue;
    return source.slice(0, i);
  }
  return source;
}

const schemeText = new RegExp(
  String.raw`^${schemeStart.source}(?:\[(?![^\s\[\]\\]*\][(\[])|!(?!\[)|[^\s<\\\x60*~_!\[])+`,
  "u",
);
const addressStart = new RegExp(
  String.raw`^(?:${schemeStart.source}|${bareUrlStart.source})`,
  "u",
);
const gfm = Lexer.rules.inline.gfm;
const postInlineRules = {
  ...gfm,
  autolink: new RegExp(
    gfm.autolink.source.replace(")>", String.raw`|www\d{0,3}\.[^\s<>]+)>`),
  ),
  // Keep Marked's mail captures and trimming of punctuation and entities.
  url: new RegExp(
    "^" +
      phone.source +
      "|" +
      gfm.url.source.replace(
        String.raw`www\.)(?:[a-zA-Z0-9\-]+\.?)+[^\s<]*`,
        bareUrlStart.source + String.raw`)[^\s<]+`,
      ),
    "u",
  ),
  // Treat Unicode quotes and dots like their ASCII equivalents. Keep
  // punctuation inside paths, IPv6 addresses and bracketed query values.
  _backpedal: new RegExp(
    gfm._backpedal.source.replaceAll(
      ".,",
      ".,«»“”‘’｡" + fullWidthPunctuation.source.slice(1, -1),
    ),
  ),
  // Keep the GFM text matcher in its original UTF-16 mode. In particular,
  // WebKit can fail to consume plain text with the Unicode URL lookahead
  // embedded in this rule. Check address boundaries in inlineText instead.
  text: new RegExp(
    gfm.text.source.replace(String.raw`|(?<![^\s*_~(])www\.`, ""),
  ),
  // A space before a balanced group is part of the destination.
  // Quoted titles still begin a separate field.
  link: new RegExp(
    gfm.link.source
      .replace("(?!<)(?:", String.raw`(?![< ])(?: +(?=[^ \t\n)])|`)
      // Prefer a complete quoted title, otherwise spaces and quotes belong
      // to the path. Mattermost does not use a parenthesized title.
      .replace(String.raw`+|(?=\))`, String.raw`+?|(?=\))`)
      .replaceAll(String.raw`\((?:\\[^ `, String.raw`\((?: |\\[^ `)
      // Mattermost accepts either quote at each edge of the title.
      .replace(
        /\("\(\?:.*$/u,
        String.raw`(["'](?:[^"')]|[)](?!\s*!?\[[^\]\n]*\]\()|["'](?![ \t\n]*\)(?!["']\))))*["']))?[ \t\n]*\)`,
      ),
  ),
};

// Isolate the image-only size field between the destination and title.
// Marked then handles the destination itself, including <angle brackets>.
const sizedImage = new RegExp(
  postInlineRules.link.source
    .replace("^!?", "^(!")
    .replace(
      String.raw`)(?:(?:[ \t]+`,
      String.raw`))([ \t\n]+=(?:\d+(?:[xX]\d*)?|[xX]\d+))(?:(?:[ \t]+`,
    ),
);

// Let Marked pair the outer delimiters before parsing the contents. A
// potential formula can hide operators only when the same delimiter can
// still close after it. Otherwise a currency amount can mask the end of
// the emphasis and swallow the next dollar sign.
class FormulaHooks extends Hooks {
  override emStrongMask(source: string) {
    const star = source.lastIndexOf("*");
    const underscore = source.lastIndexOf("_");
    if (star < 0 && underscore < 0) return source;
    return source.replace(
      /\B\$[^$\n]+\$(?!\w)/gu,
      (span: string, offset: number) => {
        const end = offset + span.length;
        return span.replace(/[*_]/gu, (marker) =>
          end <= (marker === "*" ? star : underscore) ? "+" : marker,
        );
      },
    );
  }
}

// Mattermost's inline TeX opens outside a word and ends before a non-word.
// Stop text at a potential opener, so escapes, links and code keep precedence.
const formulaRules = {
  ...postInlineRules,
  text: new RegExp(
    postInlineRules.text.source.replace(
      String.raw`[\s\S]*?(?:`,
      String.raw`[\s\S]*?(?:(?=\B\$)|`,
    ),
    postInlineRules.text.flags,
  ),
};

class PostTokenizer extends Tokenizer {
  private inList = false;
  private readonly projection: PostMarkdownProjection;
  private readonly startsChannelMention?: (source: string) => boolean;

  constructor(
    projection: PostMarkdownProjection,
    startsChannelMention?: (source: string) => boolean,
  ) {
    super();
    this.projection = projection;
    this.startsChannelMention = startsChannelMention;
  }

  override url(source: string): Tokens.Link | undefined {
    // A userinfo separator belongs to the whole authority, even after a
    // punctuation mark. The text rule keeps rejected schemes intact.
    if (/^(?:ftp:|xmpp:|https?:\/\/[^\s/?#<]*@)/iu.test(source)) return;
    return super.url(webCandidate(source));
  }

  override inlineText(source: string) {
    if (this.rules.inline.text === headingInlineRules.text)
      return super.inlineText(source);
    // Marked tries url first. Keep a rejected scheme and its path together
    // so a domain within it cannot turn into a separate link.
    const raw = schemeText.exec(source)?.[0];
    if (raw) return { type: "text" as const, raw, text: raw };
    const token = super.inlineText(source);
    if (!token) return;
    for (const boundary of token.raw.matchAll(
      /[\s*_~(\[{"'«“‘「『【：（［｛、，,]/gu,
    )) {
      const start = boundary.index + 1;
      if (start === token.raw.length) break;
      if (source.startsWith("](", start - 2)) continue;
      if (addressStart.test(source.slice(start)))
        return super.inlineText(source.slice(0, start));
    }
    return token;
  }

  override link(source: string) {
    const sized = source.startsWith("![") ? sizedImage.exec(source) : null;
    const link = super.link(
      sized
        ? sized[1] + source.slice(sized[1].length + sized[4].length)
        : source,
    );
    // For spaced paths the WebApp balances literal parentheses. Ordinary
    // destinations keep Marked escapes used by paste and quote selection.
    if (link?.href.includes(" ")) {
      let depth = 0;
      for (const char of link.href) {
        if (char === "(" && ++depth > 2) return;
        if (char === ")" && --depth < 0) return;
      }
      if (depth !== 0) return;
    }
    if (sized && link?.type === "image") {
      link.raw = sized[0];
      link.href += sized[4];
    }
    return link;
  }

  override del(
    source: string,
    maskedSource: string,
    previousCharacter?: string,
  ): Tokens.Del | undefined {
    if (this.startsChannelMention && !this.lexer.state.inLink) {
      // The WebApp closes ~~strike~~ before the tilde of an adjacent channel name.
      const adjacentStrike = doubleTildeStrike(
        source,
        this.lexer,
        this.startsChannelMention,
        maskedSource.slice(-source.length),
      );
      if (adjacentStrike) return adjacentStrike;
      if (
        !/[A-Za-z0-9_]/u.test(previousCharacter ?? "") &&
        this.startsChannelMention(source)
      )
        return;
    }
    return super.del(source, maskedSource, previousCharacter);
  }

  override blockquote(
    source: string,
    belongsToList = this.inList,
  ): Tokens.Blockquote | undefined {
    if (this.projection === "channels") return super.blockquote(source);
    const opening = webAppQuoteLine.exec(source);
    if (!opening) return;
    // The pinned WebApps keep every contiguous line in the quote, including
    // lazy list lines, until an unmarked blank line or link definition.
    let end = opening[0].length;
    let labelEnd = -1;
    let validDestination = false;
    while (
      source[end] === "\n" &&
      source[end + 1] &&
      source[end + 1] !== "\n"
    ) {
      const next = end + 1;
      const newline = source.indexOf("\n", next);
      const lineEnd = newline < 0 ? source.length : newline;
      const label = webAppDefinitionLabel.exec(source.slice(next, lineEnd));
      if (label) {
        const start = next + label[0].length;
        // A label can wrap. Reuse its first closing bracket for later candidates.
        if (labelEnd < start) {
          const closing = source.indexOf("]", start);
          labelEnd = closing < 0 ? source.length : closing;
          validDestination =
            closing >= 0 &&
            webAppDefinitionDestination.test(source.slice(closing));
        }
        if (validDestination && labelEnd > start) break;
      }
      end = lineEnd;
    }
    while (source[end] === "\n") end++;
    const raw = source.slice(0, end);
    const text = raw.replace(/^ *> ?/gmu, "");
    const { state } = this.lexer;
    const { inBlockquote, top } = state;
    const inList = this.inList;
    this.inList = belongsToList;
    state.inBlockquote = true;
    try {
      return {
        type: "blockquote",
        raw,
        text,
        tokens: this.lexer.blockTokens(text),
      };
    } finally {
      state.top = top;
      state.inBlockquote = inBlockquote;
      this.inList = inList;
    }
  }

  override paragraph(source: string): Tokens.Paragraph | undefined {
    if (this.projection === "channels") return super.paragraph(source);
    // Leave trailing blank lines for the next block's boundary check.
    const text = notificationBlockRules.paragraph
      .exec(source)?.[1]
      ?.replace(/\n+$/u, "");
    if (text)
      return {
        type: "paragraph",
        raw: text,
        text,
        tokens: this.lexer.inline(text),
      };
  }

  override def(source: string): Tokens.Def | undefined {
    if (this.projection === "notification") return;
    return super.def(source);
  }

  override list(source: string): Tokens.List | undefined {
    if (this.projection === "notification" && !webAppListBullet.test(source))
      return;
    const firstItem = this.rules.block.list.exec(source);
    if (!firstItem) return;
    const previous = this.inList;
    if (!previous) source = this.beforeFollowingTable(source, firstItem);
    // A quote can start its own block pass inside a list item.
    this.inList = true;
    try {
      return super.list(source);
    } finally {
      this.inList = previous;
    }
  }

  private beforeFollowingTable(source: string, firstItem: RegExpExecArray) {
    const marker = firstItem[1].trim();
    const sameList = this.rules.other.listItemRegex(
      marker.length > 1 ? `\\d{1,9}\\${marker.at(-1)}` : `\\${marker}`,
    );
    const rules = this.rules.other;
    let indent = listContentIndent(firstItem);
    let oneLine = true;
    let emptyLines = 0;
    let newline = source.indexOf("\n");
    while (newline !== -1) {
      const offset = newline + 1;
      if (offset >= source.length) break;
      const rest = source.slice(offset);
      if (this.projection === "notification") {
        if (rest[0] === "\n") {
          emptyLines++;
          newline = offset;
          continue;
        }
        if (emptyLines >= 2) return source.slice(0, offset);
        emptyLines = 0;
      }
      // Match the current Marked list's boundaries before looking for a lazy tail.
      if (
        rules.hrRegex(indent).test(rest) ||
        rules.fencesBeginRegex(indent).test(rest) ||
        rules.headingBeginRegex(indent).test(rest) ||
        rules.htmlBeginRegex(indent).test(rest) ||
        rules.blockquoteBeginRegex(indent).test(rest)
      )
        break;
      if (rules.nextBulletRegex(indent).test(rest)) {
        const item = sameList.exec(rest);
        if (!item) break;
        indent = listContentIndent(item);
        oneLine = true;
      } else if (rest[0] === " " || rest[0] === "\t") {
        oneLine = false;
      } else if (rest[0] !== "\n") {
        if (oneLine && tableHeader(rest, "line-or-end"))
          return source.slice(0, offset);
        break;
      }
      newline = source.indexOf("\n", offset);
    }
    return source;
  }

  notificationBlock(
    source: string,
    tokens: Token[],
  ):
    | Tokens.Table
    | Tokens.Blockquote
    | Tokens.Def
    | Tokens.Paragraph
    | undefined {
    const html = notificationBlockRules.html.exec(source);
    if (html && !this.rules.block.code.test(source)) {
      const raw = html[0];
      return {
        type: "paragraph",
        raw,
        text: raw,
        tokens: this.lexer.inline(raw),
      };
    }
    if (this.inList) return;
    if (!this.lexer.state.inBlockquote && !this.rules.block.code.test(source)) {
      const match = notificationBlockRules.def.exec(source);
      if (match) {
        const [raw, label, href, title] = match;
        const tag = label.toLowerCase();
        this.lexer.tokens.links[tag] = { href, title };
        return { type: "def", raw, tag, href, title };
      }
    }
    const last = tokens.at(-1);
    const gap = last?.type === "space" ? last : undefined;
    const previous = gap ? tokens.at(-2) : last;
    const blankLine = gap?.raw.includes("\n\n");
    const followsList =
      previous?.type === "list" && !gap?.raw.includes("\n\n\n");
    const { blockquote, code, fences, heading } = this.rules.block;
    if (followsList) {
      const item = previous.items.at(-1)?.text;
      const continued =
        item === "" || item?.includes("\n") || gap?.raw.includes(" ");
      if (source.startsWith(" ") || (!blankLine && continued)) {
        // Marked can close its list before the legacy continuation. A quote
        // still belongs to that list and inherits its table and link rules.
        if (webAppQuoteLine.test(source) && !code.test(source))
          return this.blockquote(source, true);
        return;
      }
    }
    // The WebApp list lexer appends a newline when handing its lazy tail back.
    const header = tableHeader(
      source,
      last?.type === "list" ? "line-or-end" : "line",
    );
    if (!header) return;
    if (followsList) {
      // The WebApp keeps different bullet styles in one list.
      const bullet = webAppListBullet.exec(source);
      const previousBullet = webAppListBullet.exec(previous.raw);
      if (
        bullet &&
        previousBullet &&
        bullet[1].length >= previousBullet[1].length
      )
        return;
    }
    // Quote reparsing can revisit a table-shaped lazy paragraph continuation.
    // A real list or quote marker can interrupt the paragraph in the WebApp.
    if (
      previous?.type === "paragraph" &&
      !blankLine &&
      !webAppListBullet.test(source) &&
      !/^ *#{1,6}/u.test(source) &&
      !blockquote.test(source)
    )
      return;
    if (code.test(source) || fences.test(source) || heading.test(source))
      return;
    return this.readTable(source, header);
  }

  override table(source: string): Tokens.Table | undefined {
    if (
      this.projection === "notification" ||
      this.lexer.state.lastToken?.type === "paragraph"
    )
      return;
    const header = tableHeader(source, "line-or-end");
    if (header) return this.readTable(source, header);
  }

  private readTable(
    source: string,
    header: NonNullable<ReturnType<typeof tableHeader>>,
  ): Tokens.Table {
    const align = cells(header.delimiter).map(alignment);
    const tokenizeRow = (line: string, header: boolean) =>
      cells(line).map((text, index) => ({
        text,
        tokens: this.lexer.inline(text),
        header,
        align: align[index] ?? null,
      }));
    // Both WebApps keep matching lines in the active table, even when a line
    // starts with another Markdown block marker.
    const rowPattern = header.leading ? /^ *\|/u : /\|/u;
    const rows: Tokens.TableCell[][] = [];
    let end = header.end;
    while (end < source.length) {
      const newline = source.indexOf("\n", end);
      const lineEnd = newline === -1 ? source.length : newline;
      const line = source.slice(end, lineEnd);
      if (!rowPattern.test(line)) break;
      rows.push(tokenizeRow(line, false));
      end = newline === -1 ? lineEnd : lineEnd + 1;
    }
    if (source[end - 1] === "\n") end--;
    return {
      type: "table",
      raw: source.slice(0, end),
      align,
      header: tokenizeRow(header.heading, true),
      rows,
    };
  }
}

// The notification rule follows both pinned WebApps for these block edges.
// The shared typed lexer still owns inline tokens and real table cells.
class CardHeadingTokenizer extends PostTokenizer {
  private insideQuote = false;

  override paragraph(source: string): Tokens.Paragraph | undefined {
    const paragraph = super.paragraph(source);
    if (paragraph) paragraph.raw = paragraph.raw.replace(/\n+$/u, "");
    return paragraph;
  }

  override blockquote(source: string): Tokens.Blockquote | undefined {
    const quote = notificationBlockRules.blockquote.exec(source);
    if (!quote) return;
    const previous = this.insideQuote;
    this.insideQuote = true;
    try {
      return super.blockquote(quote[0]);
    } finally {
      this.insideQuote = previous;
    }
  }

  override list(source: string): Tokens.List | undefined {
    const list = notificationBlockRules.list.exec(source);
    return list ? super.list(list[0]) : undefined;
  }

  literalHtml(source: string): Tokens.Paragraph | undefined {
    if (this.rules.block.code.test(source)) return;
    const legacy = notificationBlockRules.html.exec(source)?.[0];
    const modern = legacy ?? this.rules.block.html.exec(source)?.[0];
    if (!modern) return;
    let raw = modern;
    if (!legacy && this.lexer.state.top && !this.insideQuote) {
      // The WebApp treats unmatched block tags as literal prose and lets
      // the next reference definition end it.
      for (const { index } of modern.matchAll(/\n(?= *\[)/gu)) {
        if (notificationBlockRules.def.test(source.slice(index + 1))) {
          raw = source.slice(0, index + 1);
          break;
        }
      }
    }
    return {
      type: "paragraph",
      raw,
      text: raw,
      tokens: this.lexer.inline(raw),
    };
  }

  override def(): undefined {
    // The pinned definition rule is handled before normal block merging.
    return undefined;
  }

  referenceDefinition(source: string): Tokens.Def | undefined {
    // Only outer prose defines references in LinkOnlyRenderer.
    if (
      this.insideQuote ||
      !this.lexer.state.top ||
      notificationBlockRules.lheading.test(source) ||
      this.rules.block.code.test(source)
    )
      return;
    const match = notificationBlockRules.def.exec(source);
    if (!match) return;
    const [raw, label, href, title] = match;
    const tag = label.toLowerCase();
    this.lexer.tokens.links[tag] = { href, title };
    return { type: "def", raw, tag, href, title };
  }

  override reflink(source: string, links: Links) {
    const match =
      this.rules.inline.reflink.exec(source) ??
      this.rules.inline.nolink.exec(source);
    if (!match) return;
    // The pinned lookup collapses whitespace in a reference, but keeps its edges.
    // Definitions retain their original spacing.
    const tag = (match[2] || match[1]).replace(/\s+/gu, " ").toLowerCase();
    const definition = links[tag];
    if (!definition)
      return { type: "text" as const, raw: source[0], text: source[0] };
    const prior = this.lexer.state.inLink;
    this.lexer.state.inLink = true;
    try {
      return {
        type: match[0].startsWith("!") ? ("image" as const) : ("link" as const),
        raw: match[0],
        text: match[1],
        href: definition.href,
        title: definition.title ?? null,
        tokens: this.lexer.inlineTokens(match[1]),
      };
    } finally {
      this.lexer.state.inLink = prior;
    }
  }

  override del(source: string): Tokens.Del | undefined {
    return doubleTildeStrike(source, this.lexer);
  }

  override url(source: string): Tokens.Link | undefined {
    const match = /^tel:/iu.test(source)
      ? phone.exec(source)
      : headingInlineRules.url.exec(source);
    if (!match) return;
    const raw = match[0].replace(headingInlineRules.trailing, "");
    const text = decodeHTMLStrict(raw);
    return {
      type: "link",
      raw,
      text,
      href: /^[a-z][a-z0-9+.-]*:/iu.test(raw) ? raw : `http://${raw}`,
      autolink: true,
      tokens: [{ type: "text", raw, text }],
    };
  }
}

export function lexPostHeading(message: string) {
  const tokenizer = new CardHeadingTokenizer("channels");
  const lexer = new Lexer({
    gfm: true,
    tokenizer,
    extensions: {
      renderers: {},
      childTokens: {},
      // Marked 18 normally appends a definition to an open paragraph.
      // LinkOnlyRenderer registers the next-line definition as its own block.
      inline: [
        (source, tokens) => {
          // Marked can dispatch again just after an unmatched underscore.
          // Keep the text consumed by the WebApp across that boundary.
          const last = tokens.at(-1);
          if (
            last?.type !== "text" ||
            !last.raw.endsWith("_") ||
            !headingInlineRules.url.test(source)
          )
            return;
          const text = headingInlineRules.text.exec("_" + source)?.[0].slice(1);
          if (text) return { type: "text", raw: text, text };
        },
      ],
      block: [
        (source) =>
          tokenizer.referenceDefinition(source) ??
          tokenizer.literalHtml(source),
      ],
    },
  });
  // LinkOnlyRenderer keeps task markers as authored list text.
  tokenizer.rules.other = { ...tokenizer.rules.other, listIsTask: /(?!)/u };
  tokenizer.rules.block = {
    ...tokenizer.rules.block,
    paragraph: notificationBlockRules.paragraph,
  };
  tokenizer.rules.inline = {
    ...tokenizer.rules.inline,
    link: postInlineRules.link,
    text: headingInlineRules.text,
  };
  return lexer.lex(message);
}

function listQuotePrefix(line: string) {
  return /^(?: {0,3}> ?)*/u.exec(line)?.[0] ?? "";
}

// Only a matching closer within the item allows the fence to own outdented
// lines. An unindented paragraph after a blank starts a separate block.
function listFence(
  source: string,
  from: number,
  body: string,
  column: number,
  base: number,
  { fences, list }: { fences: RegExp; list: RegExp },
) {
  const quote = listQuotePrefix(body);
  const marker = fences.exec(body.slice(quote.length))?.[1];
  if (!marker) return;
  const depth = quote.replaceAll(" ", "").length;
  const lines = /^([ \t]*)(\S[^\n]*)$/gmu;
  lines.lastIndex = from;
  let siblingColumn: number | undefined;
  let candidate: { end: number; depth: number } | undefined;
  for (const match of source.matchAll(lines)) {
    const indent = indentationWidth(match[1]);
    const gap = source.endsWith("\n\n", match.index);
    // A separate indented code block starts after two empty lines.
    if (indent >= 4 && source.endsWith("\n\n\n", match.index))
      return candidate ?? { end: match.index, depth };
    const prefix = listQuotePrefix(match[2]);
    const text = match[2].slice(prefix.length);
    const delimiter =
      indent < (siblingColumn ?? column) + 4
        ? fences.exec(text)?.[1]
        : undefined;
    if (delimiter && prefix.replaceAll(" ", "").length <= depth) {
      // A literal bullet can occur inside code, but a complete fence in
      // the following sibling belongs to that sibling.
      if (siblingColumn && delimiter !== text.trim()) return candidate;
      if (delimiter.startsWith(marker) && delimiter === text.trim()) {
        if (candidate) return;
        candidate = { end: match.index + match[0].length, depth };
        if (!siblingColumn && !(gap && indent < column)) return candidate;
        continue;
      }
    }
    if (gap && indent === 0) return candidate ?? { end: match.index, depth };
    const item = indent === base && list.exec(match[0]);
    if (item) {
      const siblingBody = item[2]?.trimStart() ?? "";
      if (
        candidate ||
        fences.test(siblingBody.slice(listQuotePrefix(siblingBody).length))
      )
        return candidate;
      siblingColumn = listContentIndent(item);
    }
  }
  return candidate;
}

// The WebApps compare the indentation with the parent marker. Marked
// requires the continuation to reach the parent's text column. Align one
// list level at a time, leaving block parsing and task handling to Marked.
class PublishedPostTokenizer extends PostTokenizer {
  override fences(source: string): Tokens.Code | undefined {
    const block = super.fences(source);
    if (!block || block.lang) return block;
    // Two empty lines can detach an indented example from a list fence.
    // Its orphan closer is literal unless it opens a complete new block.
    const previous = this.lexer.state.lastToken;
    const list = this.lexer.tokens.at(-3);
    if (
      previous?.type !== "code" ||
      previous.codeBlockStyle !== "indented" ||
      list?.type !== "list"
    )
      return block;
    const prior = lastBlock([list]);
    if (prior?.type !== "code") return block;
    const opener = this.rules.block.fences.exec(prior.raw)?.[1];
    const marker = /^ {0,3}(`{3,}|~{3,})[ \t]*\n/u.exec(block.raw)?.[1];
    const closer = /\n {0,3}(`{3,}|~{3,})[ \t]*\n?$/u;
    if (
      opener &&
      marker?.startsWith(opener) &&
      !closer.exec(prior.raw)?.[1].startsWith(opener) &&
      !closer.exec(block.raw)?.[1].startsWith(marker)
    )
      return;
    return block;
  }

  override def(source: string): Tokens.Def | undefined {
    // A reference immediately after a quoted list is visible quote text.
    const { inBlockquote, lastToken } = this.lexer.state;
    if (inBlockquote && lastToken?.type === "list") return;
    return super.def(source);
  }

  // The WebApps recognize a setext heading before trying a list. Marked
  // excludes marker-shaped lines from its own setext rule.
  override lheading(source: string): Tokens.Heading | undefined {
    if (this.rules.block.list.test(source)) {
      const match = notificationBlockRules.lheading.exec(source);
      if (match) {
        const [raw, text, underline] = match;
        return {
          type: "heading",
          raw,
          text,
          depth: underline[0] === "=" ? 1 : 2,
          tokens: this.lexer.inline(text),
        };
      }
    }
    return super.lheading(source);
  }

  protected endsAtDefinition(_source: string, _offset: number, _line: string) {
    return false;
  }

  override list(source: string): Tokens.List | undefined {
    const { list, hr } = this.rules.block;
    const first = list.exec(source);
    if (!first) return;
    if (first[1].endsWith(")")) return super.list(source);
    if (notificationBlockRules.lheading.test(source)) return;
    const base = first[1].search(/\S/u);
    // When the WebApp splits an item at an unindented bullet, the original
    // indent still governs where the list span ends at the next blank line.
    const previous = this.lexer.state.lastToken;
    const outdented =
      base === 0 && previous?.type === "list" && previous.raw.startsWith(" ");
    const padding: { at: number; width: number }[] = [];
    let column = listContentIndent(first);
    const itemFence = (item: RegExpExecArray, from: number) => {
      const body = item[2] ?? "";
      if (indentationWidth(body, item[1].length) <= 4)
        return listFence(
          source,
          from,
          body.trimStart(),
          column,
          base,
          this.rules.block,
        );
    };
    let offset = first[0].length;
    let literal = itemFence(first, offset);
    let aligned = "";
    let unchanged = 0;
    let continuation = false;
    while (offset < source.length) {
      const rest = source.slice(offset);
      const end = rest.indexOf("\n");
      const line = end < 0 ? rest : rest.slice(0, end);
      const content = line.search(/[^ \t]/u);
      const indent = indentationWidth(line);
      const bullet = list.exec(line);
      const inFence = literal && offset < literal.end;
      const next = offset + line.length + (end < 0 ? 0 : 1);
      if (
        !inFence &&
        ((source.endsWith("\n\n\n", offset) &&
          (indent <= base || indent >= 4 || bullet)) ||
          (outdented && indent === 0 && source.endsWith("\n\n", offset)) ||
          (notificationDefinitionRule.test(line) &&
            (indent < column ||
              indent >= 4 ||
              this.endsAtDefinition(source, offset, line))) ||
          (indent < column &&
            (bullet?.[1].endsWith(")") || (indent <= base && hr.test(rest)))))
      )
        break;
      if (content < 0) continuation = false;
      // Only equal indents are siblings. Once a nested item has a
      // continuation, its next bullet can reach column zero on outdent.
      else if (
        inFence ||
        (indent !== base && (indent > 0 || (continuation && bullet)))
      ) {
        continuation =
          !!inFence ||
          !!bullet ||
          webAppListBullet.test(line) ||
          indent >= column;
        const body = line.slice(content);
        if (!inFence && indent < column + 4)
          literal = listFence(
            source,
            next,
            body,
            column,
            base,
            this.rules.block,
          );
        // Keep lazy quoted code lines inside the quote when Marked strips
        // the list indent. Only the original source is exposed to callers.
        const missingQuote =
          inFence && literal?.depth
            ? "> ".repeat(
                Math.max(
                  0,
                  literal.depth -
                    listQuotePrefix(body).replaceAll(" ", "").length,
                ),
              )
            : "";
        const webIndent = line
          .slice(0, content)
          .replaceAll("\t", "    ").length;
        const extra = Math.max(column, webIndent) - indent;
        if (extra || missingQuote) {
          const at = offset + Math.min(content, column);
          const pad = " ".repeat(extra) + missingQuote;
          padding.push({ at, width: pad.length });
          aligned += source.slice(unchanged, at) + pad;
          unchanged = at;
        }
      } else {
        if (indent < base) break;
        if (bullet) {
          column = listContentIndent(bullet);
          literal = itemFence(bullet, next);
          continuation = false;
        } else {
          // A simple item ends at the first unindented line. Multiline
          // items can have lazy continuations, e.g. inside quoted code.
          if (
            !continuation ||
            this.rules.block.heading.test(rest) ||
            this.rules.block.blockquote.test(rest) ||
            this.rules.block.fences.test(rest)
          )
            break;
        }
      }
      offset = next;
    }
    const input = aligned + source.slice(unchanged, offset);
    const parsed = super.list(input);
    if (!parsed || !aligned) return parsed;

    // The outer lexer advances by raw.length. Restore the authored lines
    // even if Marked stopped before the end of the candidate list.
    let cursor = 0;
    let next = 0;
    for (const item of parsed.items) {
      const start = cursor;
      cursor += item.raw.length;
      while (next < padding.length && padding[next].at < cursor) {
        cursor -= padding[next++].width;
      }
      item.raw = source.slice(start, cursor);
    }
    parsed.raw = source.slice(0, cursor);
    return parsed;
  }
}

class MentionPostTokenizer extends PublishedPostTokenizer {
  private insideQuote = false;

  override html(): undefined {
    return undefined;
  }

  private continuesListText() {
    const { top, lastToken } = this.lexer.state;
    return !top && lastToken?.type === "text";
  }

  override def(source: string): Tokens.Def | undefined {
    if (this.insideQuote || this.continuesListText()) return super.def(source);
  }

  private withParagraph(raw: string): Tokens.Paragraph {
    return {
      type: "paragraph",
      raw,
      text: raw,
      tokens: this.lexer.inline(raw),
    };
  }

  override blockquote(source: string): Tokens.Blockquote | undefined {
    // Inside the quote, keep the same nested blocks and lazy lines as publishing.
    if (this.insideQuote) return super.blockquote(source);
    const legacy = notificationQuote.exec(source)?.[0];
    const span = legacy ?? this.rules.block.blockquote.exec(source)?.[0];
    if (!span) return;
    const [published, ...rest] = lexPostMarkdown(span);
    const afterQuote = rest.find((token) => !isEmptyBlock(token));
    // Keep a visible code block outside a quote as well as a code block
    // inside it. Other continuations retain the pinned quote grammar.
    const raw =
      published?.type === "blockquote" &&
      (!legacy ||
        afterQuote?.type === "code" ||
        lastBlock((published as Tokens.Blockquote).tokens)?.type === "code")
        ? published.raw
        : legacy;
    if (!raw) return;
    // Marked restores its quote flag before reparsing a lazy list continuation.
    this.insideQuote = true;
    try {
      return super.blockquote(raw);
    } finally {
      this.insideQuote = false;
    }
  }

  override paragraph(source: string): Tokens.Paragraph | undefined {
    if (this.insideQuote) return super.paragraph(source);
    const text = notificationParagraph.exec(source)?.[1];
    if (!text) return;
    const boundary = this.rules.block.paragraph.exec(source)?.[1];
    if (boundary && boundary.trimEnd().length !== text.trimEnd().length) {
      // A raw marker can belong to a literal HTML or an already active block.
      // Interrupt only at a block that the published document actually starts.
      const published = lexPostMarkdown(source);
      const [paragraph] = published;
      const next = published.find(
        (block, index) => index > 0 && !isEmptyBlock(block),
      );
      if (
        paragraph?.type === "paragraph" &&
        (next?.type === "code" ||
          (boundary.length < text.length &&
            (next?.type === "list" || next?.type === "table")))
      )
        return this.withParagraph(paragraph.raw.replace(/\n+$/u, ""));
    }
    return this.withParagraph(text.replace(/\n+$/u, ""));
  }

  protected override endsAtDefinition(
    source: string,
    offset: number,
    line: string,
  ) {
    if (this.insideQuote) return false;
    // Fenced lines have already been excluded by the shared list scan.
    // An authored table row or indented code can also look like a definition.
    const last = lastBlock(
      lexPostMarkdown(source.slice(0, offset + line.length)),
    );
    return !(
      (last?.type === "code" ||
        (last?.type === "table" && line.includes("|"))) &&
      last.raw.trimEnd().endsWith(line.trim())
    );
  }

  override text(source: string): Tokens.Text | undefined {
    const raw = this.rules.block.text.exec(source)?.[0];
    if (raw)
      return { type: "text", raw, text: raw, tokens: this.lexer.inline(raw) };
  }

  private notificationDefinition(source: string): Tokens.Def | undefined {
    // Let Marked merge a definition-shaped continuation into the list's text.
    if (this.insideQuote || this.continuesListText()) return;
    const rule = this.lexer.state.top
      ? notificationDefinitionRule
      : notificationBlockRules.def;
    const legacy = rule.exec(source);
    // The pinned one-line definition keeps unmatched URL punctuation and
    // leaves a quoted title on the following line in visible prose.
    if (legacy) {
      const [raw, label, href, title] = legacy;
      return {
        type: "def",
        tag: label.replace(/\s+/gu, " ").toLowerCase(),
        raw,
        href,
        title,
      };
    }
    // A definition that continues an existing paragraph is displayed as text.
    const previous = this.lexer.state.lastToken?.type;
    if (previous === "paragraph" || previous === "text") return;
    return super.def(source);
  }

  private notificationHtml(source: string) {
    const legacy = notificationBlockRules.html.exec(source)?.[0];
    const published = this.rules.block.html.exec(source)?.[0];
    if (legacy) {
      // A blank line can end the displayed HTML before the legacy closing tag.
      if (
        published &&
        published.length < legacy.length &&
        containsPublishedBoundary(
          lexPostMarkdown(legacy.slice(published.length)),
          (token) => token.type === "code",
        )
      )
        return published;
      return legacy;
    }
    const openingLine = published?.indexOf("\n") ?? -1;
    if (!published || openingLine < 0) return;
    if (this.rules.block.code.test(source.slice(published.length)))
      return published;
    // The pinned lexer treats standalone definitions after a tag as Markdown.
    // Inside a quoted or listed part of block HTML, the visible line is literal.
    const opening = this.rules.inline.tag.exec(published.trimStart())?.[0];
    const blockTag = !!opening && notificationBlockRules.html.test(opening);
    if (
      containsPublishedBoundary(
        lexPostMarkdown(published.slice(openingLine + 1)),
        (token, nested) =>
          (token.type === "code" && token.codeBlockStyle !== "indented") ||
          (token.type === "def" && nested && blockTag),
      )
    )
      return published;
  }

  mentionBlock(source: string) {
    const code = this.code(source);
    if (code && this.insideQuote) return;
    // Let the shared lexer merge an indented continuation of a list's text.
    // Keep code ahead of the pinned HTML and definition rules.
    if (code && this.lexer.state.lastToken?.type !== "text") return code;
    const raw = this.notificationHtml(source);
    if (raw) return code ?? this.withParagraph(raw);
    const definition = this.notificationDefinition(source);
    if (!definition) return;
    if (code) return code;
    const { tag, href, title } = definition;
    this.lexer.tokens.links[tag] ??= { href, title };
    return definition;
  }
}

// WebApp period markers can start at ten digits. Keep the existing
// parenthesized extension and Marked's indentation and whitespace rules.
function publishedBulletRule(rule: RegExp) {
  return new RegExp(
    rule.source.replace(
      String.raw`\d{1,9}[.)]`,
      String.raw`(?:\d{1,10}\.|\d{1,9}\))`,
    ),
    rule.flags,
  );
}

function publishedListRules(tokenizer: PostTokenizer) {
  const { other } = tokenizer.rules;
  const mixed = other.listItemRegex(String.raw`(?:[*+-]|\d{1,10}\.)`);
  tokenizer.rules = {
    ...tokenizer.rules,
    // Mattermost does not start a table inside an already open paragraph.
    block: {
      ...tokenizer.rules.block,
      paragraph,
      list: publishedBulletRule(tokenizer.rules.block.list),
    },
    other: {
      ...other,
      listInterruptsParagraph,
      nextBulletRegex: (indent) =>
        publishedBulletRule(other.nextBulletRegex(indent)),
      listItemRegex: (bullet) =>
        bullet.endsWith(")") ? other.listItemRegex(bullet) : mixed,
    },
  };
}

// A mailto recipient list or a rejected scheme can span several tokens.
// Keep the address literal until whitespace or an unmatched delimiter.
function addressLength(source: string) {
  const close: string[] = [];
  for (let i = 1; i < source.length; i++) {
    const char = source[i];
    if (/[\s<>"«»“”]/u.test(char)) return i;
    if (char === "(") close.push(")");
    if (char === "[") close.push("]");
    if (char === "{") close.push("}");
    if ((char === ")" || char === "]" || char === "}") && close.pop() !== char)
      return i;
  }
  return source.length;
}

// Keep the full source available to Marked. A code span or emphasis can
// continue past the whitespace that ends a URL. Nested inline runs
// inherit the part of the address that overlaps their source.
class PostLexer extends Lexer {
  private remaining = "";
  private addressEnd = Infinity;

  override inlineTokens(src: string, tokens?: Token[]): Token[] {
    const { remaining, addressEnd } = this;
    if (remaining.length > addressEnd) {
      const start = remaining.indexOf(src);
      this.addressEnd =
        start < 0
          ? Infinity
          : Math.max(0, src.length - (remaining.length - addressEnd - start));
    }
    try {
      return super.inlineTokens(src, tokens);
    } finally {
      this.remaining = remaining;
      this.addressEnd = addressEnd;
    }
  }

  inAddress(source: string) {
    if (source.length <= this.addressEnd && schemeText.test(source))
      this.addressEnd = source.length - addressLength(source);
    this.remaining = source;
    return source.length > this.addressEnd;
  }
}

export function lexPostMarkdown(
  message: string,
  projection: PostMarkdownProjection | "mention" = "channels",
  channelMention?: {
    starts: (source: string) => boolean;
    ends: (tokens: readonly Token[]) => boolean;
  },
  inlineMath = false,
) {
  if (projection === "mention") {
    const tokenizer = new MentionPostTokenizer("channels");
    const lexer = new Lexer({
      gfm: true,
      tokenizer,
      extensions: {
        renderers: {},
        childTokens: {},
        block: [(source) => tokenizer.mentionBlock(source)],
      },
    });
    tokenizer.rules.inline = postInlineRules;
    publishedListRules(tokenizer);
    return lexer.lex(message);
  }
  const tokenizer =
    projection === "channels"
      ? new PublishedPostTokenizer(projection, channelMention?.starts)
      : new PostTokenizer(projection, channelMention?.starts);
  const lexer: PostLexer = new PostLexer({
    gfm: true,
    hooks: inlineMath ? new FormulaHooks() : undefined,
    tokenizer,
    ...(projection === "channels" &&
      (channelMention || inlineMath) && {
        extensions: {
          renderers: {},
          childTokens: {},
          inline: [
            (source, tokens) => {
              const previous = tokens.at(-1);
              if (
                inlineMath &&
                !lexer.inAddress(source) &&
                source[0] === "$" &&
                !(
                  (previous?.type === "text" || previous?.type === "link") &&
                  /\w$/u.test(previous.raw)
                )
              ) {
                const match = /^\$[^$\n]+\$(?!\w)/u.exec(source);
                if (match)
                  return { type: "codespan", raw: match[0], text: match[0] };
              }
              if (
                !channelMention ||
                source[0] !== "~" ||
                source[1] === "~" ||
                tokenizer.lexer.state.inLink ||
                !channelMention.ends(tokens)
              )
                return;
              // A single tilde after a confirmed name is literal, even before more text.
              return { type: "text", raw: "~", text: "~" };
            },
          ],
        },
      }),
    ...(projection === "notification" && {
      extensions: {
        block: [
          (source, tokens) => tokenizer.notificationBlock(source, tokens),
        ],
        renderers: {},
        childTokens: {},
      },
    }),
  });
  tokenizer.rules.inline =
    inlineMath && projection === "channels" ? formulaRules : postInlineRules;
  if (projection === "channels") publishedListRules(tokenizer);
  else
    tokenizer.rules = {
      ...tokenizer.rules,
      block: {
        ...tokenizer.rules.block,
        heading: notificationBlockRules.heading,
        paragraph: notificationBlockRules.paragraph,
      },
    };
  // The pinned WebApp lexers normalize these three characters before parsing.
  const source =
    projection === "notification"
      ? message
          .replaceAll("\t", "    ")
          .replaceAll("\u00a0", " ")
          .replaceAll("\u2424", "\n")
      : message;
  return lexer.lex(source);
}
