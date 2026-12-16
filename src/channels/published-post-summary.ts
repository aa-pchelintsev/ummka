import type {
  CardExcerptSource,
  IntegrationCard,
} from "../mattermost/integration-cards.ts";
import { publishedLinkTarget } from "./published-link-target.ts";
import {
  hasPublishedMessage,
  type PublishedInline,
  publishedHeadingDocument,
  publishedInlineText,
  publishedPostDocument,
} from "./published-post-document.ts";
import {
  compactPostText,
  publishedPostExcerpt,
} from "./published-post-excerpt.ts";

type Document = ReturnType<typeof publishedPostDocument>;
type Inline = Extract<
  Document[number],
  { kind: "paragraph" }
>["children"][number];

function hasInlineStructure(node: Inline): boolean {
  return (
    node.kind === "code" ||
    node.kind === "imageDescription" ||
    ("children" in node && node.children.some(hasInlineStructure))
  );
}

function hasVisibleParagraph(children: readonly Inline[]) {
  return (
    children.some(hasInlineStructure) ||
    Boolean(publishedInlineText(children).trim())
  );
}

export function visibleMessageBlocks(message?: string, inlineMath = false) {
  if (!message?.trim()) return [];
  const blocks = publishedPostDocument({ message }, "channels", inlineMath);
  return blocks.some(
    (block) =>
      block.kind !== "paragraph" || hasVisibleParagraph(block.children),
  )
    ? blocks
    : [];
}

function hasNonTextContent(block: Document[number]): boolean {
  if (block.kind === "quote") return block.blocks.some(hasNonTextContent);
  if ("children" in block) return block.children.some(hasInlineStructure);
  return (
    block.kind === "list" || block.kind === "rule" || block.kind === "table"
  );
}

const cardBodies = new WeakMap<
  CardExcerptSource,
  {
    inlineMath: boolean;
    body: { blocks: Document; excerpt: string; visible: boolean };
  }
>();

export function integrationCardFields(
  card: IntegrationCard,
  inlineMath = false,
) {
  const fields = card.fields
    .filter((field) => field.title?.trim() || field.value?.trim())
    .map((field) => ({
      title: field.title ?? "",
      blocks: field.value
        ? publishedPostDocument(
            { message: field.value },
            "channels",
            inlineMath,
          )
        : [],
      short: field.short,
      paired: false,
    }));
  for (let i = 0; i + 1 < fields.length; i++) {
    if (fields[i].short && fields[i + 1].short) {
      fields[i].paired = true;
      fields[++i].paired = true;
    }
  }
  return fields;
}

export function integrationCardHeading(card: CardExcerptSource) {
  const source = card.title?.trim() ?? "";
  const target = publishedLinkTarget(card.titleLink ?? "");
  const nodes: PublishedInline[] = !source
    ? []
    : target
      ? [
          {
            kind: "linkLabel",
            target,
            children: [{ kind: "text", text: source }],
          },
        ]
      : publishedHeadingDocument(source);
  return { nodes, text: publishedInlineText(nodes).trim() };
}

export function integrationCardBody(
  card: CardExcerptSource,
  inlineMath = false,
) {
  const cached = cardBodies.get(card);
  if (cached?.inlineMath === inlineMath) return cached.body;
  const blocks = card.text
    ? publishedPostDocument({ message: card.text }, "channels", inlineMath)
    : [];
  const excerpt = publishedPostExcerpt(blocks);
  const body = {
    blocks,
    excerpt,
    visible: Boolean(excerpt) || blocks.some(hasNonTextContent),
  };
  cardBodies.set(card, { inlineMath, body });
  return body;
}

export function publishedPostPreview(
  post: { message?: string; cards?: readonly CardExcerptSource[] },
  options?: Parameters<typeof compactPostText>[1],
) {
  if (hasPublishedMessage(post) && post.message.trim()) {
    const blocks = publishedPostDocument(post);
    // A visible structure can take precedence without having a text excerpt.
    if (blocks.length) return compactPostText(blocks, options);
  }
  const blocks: Document = [];
  for (const card of post.cards ?? []) {
    const heading = integrationCardHeading(card);
    if (heading.text)
      blocks.push({
        kind: "paragraph",
        children: heading.nodes,
      });
    else {
      const body = integrationCardBody(card);
      if (body.excerpt) blocks.push(...body.blocks);
    }
  }
  const preview = compactPostText(blocks, options);
  return preview.text ? preview : undefined;
}

export function publishedPostSummary(
  post: Parameters<typeof publishedPostPreview>[0],
) {
  return publishedPostPreview(post)?.text;
}
