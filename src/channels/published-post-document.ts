import { decodeHTMLStrict } from "entities/decode";
import type { MarkedToken, Token, Tokens } from "marked";
import type { PostChannelMentions } from "../mattermost/channel-post-records.ts";
import {
  emojiShortcodePattern,
  lexPostHeading,
  lexPostMarkdown,
} from "../mattermost/post-markdown-lexer.ts";

import {
  followsEmailLocalPart,
  inlineEmailSource,
  possibleEmailQuote,
  quotedEmailSpans,
} from "./mention-email.ts";
import { textEmoticons } from "./post-emoticons.ts";
import { publishedLinkTarget } from "./published-link-target.ts";

type Destination = ReturnType<typeof publishedLinkTarget>;
export type InlineIllustration = {
  index: number;
  markdown: string;
  width?: number;
  height?: number;
  title?: string;
  linked?: boolean;
};

export type PublishedInline =
  | { kind: "text" | "code"; text: string }
  | { kind: "formula"; text: string }
  | {
      kind: "emoji";
      name: string;
      text: string;
      emoticon?: true;
      quoteSource?: string;
    }
  | { kind: "hashtag"; text: string; mail?: string }
  | { kind: "mention"; handle: string; text: string }
  | {
      kind: "imageDescription";
      text: string;
      target: Destination;
      illustration?: InlineIllustration;
    }
  | {
      kind: "linkLabel";
      children: PublishedInline[];
      target: Destination;
      showAddress?: true;
    }
  | { kind: "lineBreak" }
  | {
      kind: "emphasis" | "strong" | "strike";
      children: PublishedInline[];
    };

export type PublishedBlock =
  | { kind: "paragraph"; children: PublishedInline[] }
  | { kind: "heading"; level: number; children: PublishedInline[] }
  | { kind: "quote"; blocks: PublishedBlock[] }
  | {
      kind: "codeBlock";
      language: string | null;
      info?: string;
      formulaSource?: string;
      text: string;
    }
  | { kind: "rule" }
  | { kind: "literal"; text: string }
  | {
      kind: "table";
      align: ("left" | "center" | "right" | null)[];
      header: PublishedInline[][];
      rows: PublishedInline[][][];
    }
  | {
      kind: "list";
      start: number | null;
      loose: boolean;
      items: { taskMarker: string | null; blocks: PublishedBlock[] }[];
    };

// Keep the full 12.1 remote handle until its visible boundary is checked.
const authoredMention = /@([A-Za-z0-9._-]+(?::[A-Za-z0-9._-]+)?)/u;
const channelNameCharacter = "[A-Za-z0-9._-]";
const channelNameStart = new RegExp(`^${channelNameCharacter}`, "u");
const channelNameText = new RegExp(`^${channelNameCharacter}+$`, "u");
const channelMentionTail = new RegExp(`~${channelNameCharacter}*$`, "u");
const channelMentionHead = /^~((?:[A-Za-z0-9._-]|\\[._-])+)/u;
const channelMentionEnd = new RegExp(
  `(?<![A-Za-z0-9_])~(${channelNameCharacter}+)$`,
  "u",
);
// The WebApp treats a bare email address starting with # as one search term.
const hashtagEmail =
  /(?<![\p{L}\p{Nd}.!#$%&'*+/=?^_`{|}~-])#(?:[\p{L}\p{Nd}!#$%&'*+/=?^_`{|}~-]|\.(?!\.|@))*@[\p{L}\d.-]+\.\p{L}{2,5}(?!\p{L})/u;
const endsInHashtagEmail = new RegExp(`${hashtagEmail.source}$`, "u");
const hashtagPattern = `${hashtagEmail.source}|#\\p{L}[\\p{L}\\d._-]*[\\p{L}\\d]`;
const visibleHashtag = new RegExp(`^(?:${hashtagPattern})`, "u");
const authoredPattern = new RegExp(
  `${emojiShortcodePattern.source}|${authoredMention.source}|~(${channelNameCharacter}+)|(${hashtagPattern})`,
  "gu",
);
const proseBreak = /(\n|&#(?:0*10|[xX]0*[aA]);|&NewLine;)/u;

const emphasisKinds = {
  strong: "strong",
  em: "emphasis",
  del: "strike",
} as const;

function appendText(nodes: PublishedInline[], text: string) {
  if (!text) return;
  const previous = nodes.at(-1);
  if (previous?.kind === "text") previous.text += text;
  else nodes.push({ kind: "text", text });
}

export function publishedInlineText(nodes: readonly PublishedInline[]): string {
  return nodes
    .map((node) => {
      if ("children" in node) return publishedInlineText(node.children);
      return node.kind === "lineBreak" ? "\n" : node.text;
    })
    .join("");
}

function adjacentToWord(text: string) {
  let end = text.length;
  while (text[end - 1] === "_") end--;
  return /[\p{L}\p{N}\p{M}@]$/u.test(text.slice(Math.max(0, end - 2), end));
}

function bareEmailText(token: MarkedToken | undefined) {
  return token?.type === "link" &&
    token.autolink &&
    token.href === `mailto:${token.raw}`
    ? token.raw
    : "";
}

function continuesHashtag(
  tag: string,
  suffix: string,
  tokens: readonly MarkedToken[],
  next: number,
) {
  // Compare the entire visible word to the authored tag. Markdown escapes and
  // entities can extend either a normal hashtag or an email-shaped one.
  if (/^\s/u.test(suffix)) return false;
  let word = tag;
  for (;;) {
    const part = /^\S*/u.exec(suffix)?.[0] ?? "";
    word += decodeHTMLStrict(part);
    if (part.length < suffix.length) break;
    const token = tokens[next++];
    suffix =
      token?.type === "text"
        ? token.raw
        : token?.type === "escape"
          ? token.text
          : bareEmailText(token);
    if (!suffix) break;
  }
  return visibleHashtag.exec(word)?.[0] !== tag;
}

function continuesMention(
  source: string,
  end: number,
  tokens: readonly MarkedToken[],
  next: number,
) {
  const suffix = source.slice(end);
  let visible = /^[.:_-]*&/u.test(suffix) ? decodeHTMLStrict(suffix) : suffix;
  while (/^[.:_-]*$/u.test(visible)) {
    const token = tokens[next++];
    if (token?.type === "escape") visible = token.text;
    else if (token?.type === "text")
      visible = token.escaped ? token.raw : decodeHTMLStrict(token.raw);
    else return false;
  }
  return /^[.:_-]*[\p{L}\p{N}\p{M}]/u.test(visible);
}

function appendAuthoredText(
  nodes: PublishedInline[],
  source: string,
  insideLink: boolean,
  continues: (end: number, hashtag?: string) => boolean,
  inQuotedEmail: (start: number) => boolean,
  authoredPrefix: string,
  appendProse: (from: number, to: number) => void,
  channelMentions?: PostChannelMentions,
  emailSuffix = "",
) {
  const append = (text: string) => {
    for (const [index, line] of decodeHTMLStrict(text).split("\n").entries()) {
      if (index > 0) nodes.push({ kind: "lineBreak" });
      appendText(nodes, line);
    }
  };
  let start = 0;
  for (const {
    0: text,
    1: emoji,
    2: handle,
    3: channel,
    4: hashtag,
    index,
  } of (source + emailSuffix).matchAll(authoredPattern)) {
    if (index >= source.length) break;
    if (
      hashtag &&
      source[index - 1] === "&" &&
      /^#x[0-9a-f]+;/iu.test(source.slice(index))
    )
      continue;
    appendProse(start, index);
    start = index + text.length;
    const previous = nodes.at(-1);
    const prefix = previous?.kind === "text" ? previous.text : "";
    if (hashtag) {
      const before =
        prefix.at(-1) ?? source[index - 1] ?? authoredPrefix.at(-1) ?? "";
      if (
        !insideLink &&
        !/\w/u.test(before) &&
        !inQuotedEmail(index) &&
        !continues(start, text)
      ) {
        if (start > source.length) {
          nodes.push({ kind: "hashtag", text, mail: emailSuffix });
          return true;
        }
        nodes.push({ kind: "hashtag", text });
      } else append(source.slice(index, start));
      continue;
    }
    if (channel) {
      const link =
        channelMentions &&
        !insideLink &&
        !/[A-Za-z0-9_]/u.test(
          source[index - 1] ?? authoredPrefix.at(-1) ?? "",
        ) &&
        !inQuotedEmail(index)
          ? channelMentionLink(channel, channelMentions)
          : undefined;
      if (link) {
        nodes.push(link.node);
        append(channel.slice(link.length));
      } else append(text);
      continue;
    }
    if (
      inQuotedEmail(index) ||
      (handle &&
        (insideLink ||
          adjacentToWord(prefix) ||
          followsEmailLocalPart(prefix, handle) ||
          continues(start)))
    ) {
      append(text);
      continue;
    }
    nodes.push(
      emoji
        ? { kind: "emoji", name: emoji, text }
        : { kind: "mention", handle: handle.toLowerCase(), text },
    );
  }
  appendProse(start, source.length);
  return false;
}

// Match the complete visible channel name even when Marked tokenizes its punctuation separately.
function channelMentionTokens(tokens: Token[]): Token[] {
  const result: Token[] = [];
  let openName: Tokens.Text | undefined;
  for (const token of tokens as MarkedToken[]) {
    const text =
      token.type === "text" && !token.escaped
        ? token
        : openName && token.type === "escape" && /^[._-]$/u.test(token.text)
          ? { type: "text" as const, raw: token.text, text: token.text }
          : undefined;
    if (text) {
      const previous = openName;
      const continued = previous && channelNameStart.test(text.raw);
      const visible = continued
        ? {
            ...previous,
            raw: previous.raw + text.raw,
            text: previous.text + text.text,
          }
        : text;
      if (continued) result[result.length - 1] = visible;
      else result.push(visible);
      openName =
        channelMentionTail.test(text.raw) ||
        (continued && channelNameText.test(text.raw))
          ? visible
          : undefined;
      continue;
    }
    openName = undefined;
    result.push(
      token.type === "strong" || token.type === "em" || token.type === "del"
        ? { ...token, tokens: channelMentionTokens(token.tokens) }
        : token,
    );
  }
  return result;
}

function channelMentionSlug(authored: string, mentions: PostChannelMentions) {
  const name = authored.toLowerCase();
  let shortest = name.length;
  while (shortest > 1 && "._-".includes(name[shortest - 1])) shortest--;
  for (let length = Math.min(name.length, 64); length >= shortest; length--) {
    const slug = name.slice(0, length);
    if (Object.hasOwn(mentions, slug)) return slug;
  }
}

function channelMentionLink(authored: string, mentions: PostChannelMentions) {
  const slug = channelMentionSlug(authored, mentions);
  if (!slug) return;
  const { displayName, teamName } = mentions[slug];
  const node: PublishedInline = {
    kind: "linkLabel",
    target: {
      kind: "installationPath",
      href: `${encodeURIComponent(teamName)}/channels/${slug}`,
    },
    children: [{ kind: "text", text: `~${displayName}` }],
  };
  return { node, length: slug.length };
}

function channelMentionGrammar(mentions: PostChannelMentions) {
  return {
    starts(source: string) {
      const name = channelMentionHead.exec(source)?.[1];
      return (
        name !== undefined &&
        channelMentionSlug(name.replace(/\\([._-])/gu, "$1"), mentions) !==
          undefined
      );
    },
    ends(tokens: readonly Token[]) {
      const parts: string[] = [];
      for (let index = tokens.length - 1; index >= 0; index--) {
        const token = tokens[index] as MarkedToken;
        if (token.type === "escape" && /^[._-]$/u.test(token.text)) {
          parts.push(token.text);
        } else {
          if (token.type !== "text" || token.escaped) break;
          parts.push(token.raw);
          if (!channelNameText.test(token.raw)) break;
        }
      }
      const name = channelMentionEnd.exec(parts.reverse().join(""))?.[1];
      return (
        name !== undefined && channelMentionSlug(name, mentions) !== undefined
      );
    },
  };
}

function firstSpanEndingAfter<T extends { end: number }>(
  spans: readonly T[],
  offset: number,
): T | undefined {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (spans[mid].end <= offset) low = mid + 1;
    else high = mid;
  }
  return spans[low];
}

function quotedEmailAt(inlines: readonly Token[]) {
  if (!inlines.some(({ raw }) => possibleEmailQuote.test(raw))) return;
  const offsets = new Map<MarkedToken, number>();
  const addresses = [...quotedEmailSpans(inlineEmailSource(inlines, offsets))];
  return (token: MarkedToken, index: number) => {
    const offset = offsets.get(token);
    if (offset === undefined) return false;
    const start = offset + index;
    const address = firstSpanEndingAfter(addresses, start);
    return address !== undefined && start >= address.start;
  };
}

type TextNode = Extract<PublishedInline, { kind: "text" | "code" }>;
type Prose = {
  start: number;
  end: number;
  source: string;
  parts: {
    start: number;
    end: number;
    escaped: boolean;
    inEmail?: (index: number) => boolean;
  }[];
};

function renderProse(
  node: TextNode,
  runs: readonly Prose[],
): PublishedInline[] {
  const result: PublishedInline[] = [];
  let end = 0;
  for (const { start, end: limit, source, parts } of runs) {
    appendText(result, node.text.slice(end, start));
    end = limit;
    const matches = textEmoticons(
      source,
      node.text[start - 1] ?? "",
      node.text[limit] ?? "",
      (from, to) => {
        const part = firstSpanEndingAfter(parts, from);
        if (part?.inEmail?.(from - part.start)) return "literal";
        const candidate = source.slice(from, to);
        const entity = candidate.indexOf("&");
        if (entity !== -1) {
          const entityPart = firstSpanEndingAfter(parts, from + entity);
          const entityEnd = from + candidate.indexOf(";", entity);
          if (!entityPart || entityPart.escaped || entityPart.end <= entityEnd)
            return "literal";
        }
        return part?.escaped ? "escaped" : "convert";
      },
    );
    if (!matches.length) {
      appendText(result, node.text.slice(start, limit));
      continue;
    }
    // Decode each Markdown text token separately. A backslash-escaped
    // ampersand in one token cannot start an entity in the next token.
    let partIndex = 0;
    const read = (from: number, to: number) => {
      let text = "";
      while (from < to) {
        const part = parts[partIndex];
        const end = Math.min(part.end, to);
        const raw = source.slice(from, end);
        text += part.escaped ? raw : decodeHTMLStrict(raw);
        if (end === part.end) partIndex++;
        from = end;
      }
      return text;
    };
    let offset = 0;
    for (const match of matches) {
      appendText(result, read(offset, match.start));
      const text = read(match.start, match.end);
      result.push({
        kind: "emoji",
        name: match.name,
        text,
        emoticon: true,
        ...(match.escaped && { quoteSource: `\\${text}` }),
      });
      offset = match.end;
    }
    appendText(result, read(offset, source.length));
  }
  appendText(result, node.text.slice(end));
  return result;
}

// Marked also types optional extension nodes. Our shared lexer uses only its built-in grammar.
function imageDimension(value?: string) {
  const size = Number(value);
  return size > 0 && Number.isSafeInteger(size) ? size : undefined;
}

function inline(
  tokens: Token[],
  channelMentions?: PostChannelMentions,
  insideLink = false,
  inQuotedEmail = quotedEmailAt(tokens),
  images = { next: 0 },
  tableCell = false,
): PublishedInline[] {
  const nodes: PublishedInline[] = [];
  const inlines = tokens as MarkedToken[];
  // Marked handles Markdown escapes in prose, but leaves them intact
  // inside code, HTML and angle autolinks. Only TeX needs the table escape.
  const literal = (value: string) =>
    tableCell ? value.replace(/\\\|/gu, "|") : value;
  const prose = new Map<TextNode, Prose[]>();

  function appendProse(source: string, token: MarkedToken, from: number) {
    const escaped = token.type === "escape";
    for (const [index, raw] of source.split(proseBreak).entries()) {
      if (index % 2 === 1) {
        nodes.push({ kind: "lineBreak" });
        from += raw.length;
        continue;
      }
      const visible = escaped ? raw : decodeHTMLStrict(raw);
      if (visible) {
        const last = nodes.at(-1);
        const start = last?.kind === "text" ? last.text.length : 0;
        appendText(nodes, visible);
        const node = nodes.at(-1) as TextNode;
        const runs = prose.get(node) ?? [];
        prose.set(node, runs);
        let run = runs.at(-1);
        if (!run || run.end !== start) {
          run = { start, end: start, source: "", parts: [] };
          runs.push(run);
        }
        const offset = from;
        run.parts.push({
          start: run.source.length,
          end: run.source.length + raw.length,
          escaped,
          inEmail: inQuotedEmail
            ? (index) => inQuotedEmail(token, offset + index)
            : undefined,
        });
        run.source += raw;
        run.end += visible.length;
      }
      from += raw.length;
    }
  }

  let rawLink = false;
  for (let index = 0; index < inlines.length; index++) {
    const token = inlines[index];
    const linked = insideLink || rawLink;
    const previous = inlines[index - 1];
    // Escapes can split visible words across lexer tokens. Only plain text
    // supplies those boundaries, and only authored text supplies mentions.
    if (token.type === "text") {
      if (token.escaped) appendText(nodes, token.raw);
      else {
        const nextEmail =
          !linked && token.raw.includes("#")
            ? bareEmailText(inlines[index + 1])
            : "";
        const email =
          nextEmail && endsInHashtagEmail.test(token.raw + nextEmail)
            ? nextEmail
            : "";
        const consumedEmail = appendAuthoredText(
          nodes,
          token.raw,
          linked,
          (end, hashtag) =>
            hashtag
              ? continuesHashtag(
                  hashtag,
                  (token.raw + email).slice(end),
                  inlines,
                  index + (email ? 2 : 1),
                )
              : continuesMention(token.raw, end, inlines, index + 1),
          (index) => inQuotedEmail?.(token, index) ?? false,
          previous?.type === "text"
            ? previous.raw
            : previous?.type === "escape"
              ? previous.text
              : "",
          (from, to) => appendProse(token.raw.slice(from, to), token, from),
          channelMentions,
          email,
        );
        if (consumedEmail) index++;
      }
      continue;
    }
    if (token.type === "escape") {
      appendProse(token.text, token, 0);
      continue;
    }
    switch (token.type) {
      case "html":
        if ("inLink" in token) rawLink = token.inLink;
        appendText(nodes, literal(token.raw));
        break;
      case "br":
        nodes.push({ kind: "lineBreak" });
        break;
      case "codespan":
        nodes.push({
          kind: token.raw.startsWith("$") ? "formula" : "code",
          text: token.raw.startsWith("$") ? token.text : literal(token.text),
        });
        break;
      case "strong":
      case "em":
      case "del": {
        nodes.push({
          kind: emphasisKinds[token.type],
          children: inline(
            token.tokens,
            channelMentions,
            linked,
            inQuotedEmail,
            images,
            tableCell,
          ),
        });
        break;
      }
      case "link":
        if (token.autolink && inQuotedEmail?.(token, 0)) {
          appendText(nodes, literal(token.text));
        } else {
          const target = linked
            ? null
            : publishedLinkTarget(literal(token.href));
          nodes.push({
            kind: "linkLabel",
            target,
            showAddress:
              !token.autolink && target && target.kind !== "mail"
                ? true
                : undefined,
            children: token.autolink
              ? [{ kind: "text", text: literal(token.text) }]
              : inline(
                  token.tokens,
                  undefined,
                  true,
                  undefined,
                  images,
                  tableCell,
                ),
          });
        }
        break;
      case "image": {
        const size = /[ \t\n]+=(\d+|(?=x\d))(?:x(\d*))?$/iu.exec(token.href);
        const address = token.href.slice(0, size?.index);
        const target = publishedLinkTarget(address);
        const illustration =
          target?.kind === "web" || target?.kind === "sitePath"
            ? {
                index: images.next++,
                markdown: decodeHTMLStrict(address),
                width: imageDimension(size?.[1]),
                height: imageDimension(size?.[2]),
                title: token.title ? decodeHTMLStrict(token.title) : undefined,
                linked: linked || undefined,
              }
            : undefined;
        nodes.push({
          kind: "imageDescription",
          illustration,
          target: linked ? null : target,
          text: publishedInlineText(inline(token.tokens, undefined, true)),
        });
        break;
      }
      case "checkbox":
        // Its list item already owns the task marker.
        break;
      default:
        // HTML and future lexer extensions are always author text.
        appendText(nodes, token.raw);
    }
  }
  return nodes.flatMap((node) => {
    const runs = node.kind === "text" ? prose.get(node) : undefined;
    return node.kind === "text" && runs ? renderProse(node, runs) : [node];
  });
}

function taskMarker(item: Tokens.ListItem): string | null {
  const first = item.tokens[0] as MarkedToken | undefined;
  const marker = first?.type === "paragraph" ? first.tokens[0] : first;
  return marker?.type === "checkbox" ? marker.raw.trim() : null;
}

function blocks(
  tokens: Token[],
  channelMentions?: PostChannelMentions,
  images = { next: 0 },
): PublishedBlock[] {
  const readInline = (tokens: Token[], tableCell = false) =>
    inline(
      channelMentions ? channelMentionTokens(tokens) : tokens,
      channelMentions,
      false,
      undefined,
      images,
      tableCell,
    );
  const nodes: PublishedBlock[] = [];
  for (const token of tokens as MarkedToken[]) {
    switch (token.type) {
      case "paragraph":
      case "text":
        nodes.push({
          kind: "paragraph",
          children: readInline(token.tokens ?? [token]),
        });
        break;
      case "heading":
        nodes.push({
          kind: "heading",
          level: token.depth,
          children: readInline(token.tokens),
        });
        break;
      case "blockquote":
        nodes.push({
          kind: "quote",
          blocks: blocks(token.tokens, channelMentions, images),
        });
        break;
      case "hr":
        nodes.push({ kind: "rule" });
        break;
      case "code": {
        const language = token.lang?.split(/\s/u, 1)[0] || null;
        nodes.push({
          kind: "codeBlock",
          language,
          // Syntax highlighting uses the first word. TeX and quoting
          // need the entire fence info string.
          formulaSource: /^(?:tex|latex)$/iu.test(token.lang ?? "")
            ? token.raw.trimEnd()
            : undefined,
          info: token.lang && token.lang !== language ? token.lang : undefined,
          text: token.text,
        });
        break;
      }
      case "table": {
        const row = (cells: Tokens.TableCell[]) =>
          cells.map((cell) => readInline(cell.tokens, true));
        nodes.push({
          kind: "table",
          align: token.align,
          header: row(token.header),
          rows: token.rows.map(row),
        });
        break;
      }
      case "list":
        nodes.push({
          kind: "list",
          start: token.ordered ? Number(token.start) : null,
          loose: token.loose,
          items: token.items.map((item: Tokens.ListItem) => ({
            taskMarker: taskMarker(item),
            blocks: blocks(item.tokens, channelMentions, images),
          })),
        });
        break;
      case "space":
      case "def":
      case "checkbox":
        break;
      default:
        nodes.push({ kind: "literal", text: token.raw });
    }
  }
  return nodes;
}

type DisplayedPost = { message: string; channelMentions?: PostChannelMentions };
export function hasPublishedMessage(post: object): post is DisplayedPost {
  return "message" in post && typeof post.message === "string";
}
const documents = new WeakMap<
  DisplayedPost,
  {
    message: string;
    channelMentions?: PostChannelMentions;
    inlineMath: boolean;
    document: PublishedBlock[];
  }
>();

/** Takes the displayed text of a published post, including an intentionally empty body. */
export function publishedPostDocument(
  post: DisplayedPost,
  projection: Parameters<typeof lexPostMarkdown>[1] = "channels",
  inlineMath = false,
): PublishedBlock[] {
  const { message, channelMentions } = post;
  if (projection !== "channels")
    return blocks(lexPostMarkdown(message, projection));
  const cached = documents.get(post);
  if (
    cached?.message === message &&
    cached.channelMentions === channelMentions &&
    cached.inlineMath === inlineMath
  )
    return cached.document;
  const grammar =
    channelMentions && Object.keys(channelMentions).length
      ? channelMentionGrammar(channelMentions)
      : undefined;
  const document = blocks(
    lexPostMarkdown(message, projection, grammar, inlineMath),
    channelMentions,
  );
  documents.set(post, { message, channelMentions, inlineMath, document });
  return document;
}

// A card heading keeps one visual text style, with inline links active.
export function publishedHeadingDocument(message: string): PublishedInline[] {
  const heading: PublishedInline[] = [];
  const text = (value: string) => value.replace(/\n/gu, " ");
  function readInlines(nodes: readonly PublishedInline[]) {
    for (const node of nodes) {
      if (node.kind === "linkLabel") {
        heading.push({
          ...node,
          children: [
            { kind: "text", text: text(publishedInlineText(node.children)) },
          ],
        });
      } else if (
        node.kind === "mention" ||
        node.kind === "emoji" ||
        node.kind === "hashtag"
      )
        heading.push(node);
      else if ("children" in node) readInlines(node.children);
      else
        appendText(heading, node.kind === "lineBreak" ? " " : text(node.text));
    }
  }
  function readBlocks(document: readonly PublishedBlock[], tightItem = false) {
    for (const [index, block] of document.entries()) {
      if ("children" in block) readInlines(block.children);
      else if (block.kind === "quote") readBlocks(block.blocks);
      else if (block.kind === "list") {
        for (const item of block.items) readBlocks(item.blocks, !block.loose);
      } else if ("text" in block) appendText(heading, text(block.text));
      else continue;
      // WebApp appends the item separator after a nested tight list.
      const nestedList =
        tightItem &&
        block.kind === "paragraph" &&
        document[index + 1]?.kind === "list";
      if (heading.length && !nestedList) appendText(heading, " ");
    }
  }
  readBlocks(blocks(lexPostHeading(message)));
  const last = heading.at(-1);
  if (last?.kind === "text") last.text = last.text.trimEnd();
  return heading;
}
