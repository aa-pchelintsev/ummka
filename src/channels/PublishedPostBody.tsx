import {
  type CSSProperties,
  createContext,
  Fragment,
  memo,
  type ReactNode,
  type RefObject,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { isAndroid } from "../build-platform.ts";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import { CodeSyntax } from "./CodeSyntax.tsx";
import {
  DisclosureMentionVisibility,
  useDisclosureMentions,
} from "./disclosure-mentions.tsx";
import {
  CardBodyText,
  IntegrationCardDisclosure,
} from "./IntegrationCardDisclosure.tsx";
import { MessageLinkPreview } from "./MessageLinkPreview.tsx";
import { usePublishedCardButtons } from "./PublishedCardButtons.tsx";
import {
  PublishedCardImage,
  useVisibleCardImages,
} from "./PublishedCardImages.tsx";
import { CodeCopy, CodePreview } from "./PublishedCodeReader.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import { PublishedDiagram } from "./PublishedDiagram.tsx";
import {
  formulaLabels,
  MarkdownMath,
  PublishedFormula,
} from "./PublishedFormula.tsx";
import { PublishedHashtag } from "./PublishedHashtag.tsx";
import {
  PublishedInlineEmoji,
  PublishedTextEmoticon,
} from "./PublishedInlineEmoji.tsx";
import {
  type MentionProfiles,
  PublishedMention,
  PublishedMentionActions,
  PublishedMentionProfiles,
} from "./PublishedMention.tsx";
import {
  PublishedLinkNavigation,
  PublishedPostLink,
} from "./PublishedPostLink.tsx";
import {
  PublishedReaderWindow,
  type ReaderOrigin,
  tableCopy,
  tableOpenLabel,
} from "./PublishedReaderWindow.tsx";
import { publishedLinkTarget } from "./published-link-target.ts";
import {
  type InlineIllustration,
  publishedInlineText,
  publishedPostDocument,
} from "./published-post-document.ts";
import { compactPostText } from "./published-post-excerpt.ts";
import {
  integrationCardBody,
  integrationCardFields,
  integrationCardHeading,
  visibleMessageBlocks,
} from "./published-post-summary.ts";
import { registerPublishedCard } from "./published-reading-history.ts";
import {
  searchHighlightName,
  searchPostRanges,
} from "./search-post-highlight.ts";
import { useHorizontalRegion } from "./use-horizontal-region.ts";
import "./published-post.css";
import "./published-integration-card.css";

type Block = ReturnType<typeof publishedPostDocument>[number];
type Inline = Extract<Block, { kind: "paragraph" }>["children"][number];
type Locale = "en" | "ru";
const labels = {
  en: { image: "Image", task: "Task", code: "Code" },
  ru: { image: "Изображение", task: "Задача", code: "Код" },
};

function DesktopCode({
  block,
  locale,
  clipText,
}: {
  block: Extract<Block, { kind: "codeBlock" }>;
  locale: Locale;
  clipText?: boolean;
}) {
  const region = useHorizontalRegion<HTMLPreElement>(
    block.language
      ? `${labels[locale].code} (${block.language})`
      : labels[locale].code,
  );
  return (
    <div className="post-code-desktop">
      <pre {...region}>
        <code
          data-fence-info={block.info}
          className={block.language ? "language-" + block.language : undefined}
        >
          <CodeSyntax {...block} clipText={clipText} />
        </code>
      </pre>
      <CodeCopy source={block.text} locale={locale} />
    </div>
  );
}

function InlineFormula({ text, locale }: { text: string; locale: Locale }) {
  const region = useHorizontalRegion<HTMLSpanElement>(
    formulaLabels[locale].title,
  );
  return (
    <span className="post-formula-inline" {...region}>
      <PublishedFormula text={text} />
    </span>
  );
}

function DesktopFormula({
  block,
  locale,
}: {
  block: Extract<Block, { kind: "codeBlock" }>;
  locale: Locale;
}) {
  const region = useHorizontalRegion<HTMLDivElement>(
    formulaLabels[locale].title,
  );
  return (
    <div className="post-code-desktop">
      <div className="post-formula-view" {...region}>
        <PublishedFormula {...block} />
      </div>
      <CodeCopy kind="formula" source={block.text} locale={locale} />
    </div>
  );
}

function CodeBlock({
  block,
  locale,
  options,
}: {
  options: BlockOptions;
  block: Extract<Block, { kind: "codeBlock" }>;
  locale: Locale;
}) {
  const origin = useContext(PostReaderOrigin);
  const formula = !!useContext(MarkdownMath) && !!block.formulaSource;
  if (!options.clipText && block.language?.toLowerCase() === "mermaid")
    return (
      <PublishedDiagram
        key={block.text}
        text={block.text}
        info={block.info ?? block.language ?? undefined}
        locale={locale}
        origin={origin}
        highlight={options.highlight}
        section={options.section}
        file={options.documentName}
      />
    );
  if (!isAndroid || options.inlineBlocks)
    return formula ? (
      <DesktopFormula block={block} locale={locale} />
    ) : (
      <DesktopCode block={block} locale={locale} clipText={options.clipText} />
    );
  if (!origin) throw Error("Mobile code requires its post");
  return (
    <CodePreview
      source={formula ? { ...block, formula } : block}
      locale={locale}
      origin={origin}
    />
  );
}

function bodyText(text: string, clipText?: boolean) {
  return clipText ? <CardBodyText>{text}</CardBodyText> : text;
}

type ImagePost = Parameters<typeof useVisibleCardImages>[1];
const InlineImages =
  createContext<ReturnType<typeof useVisibleCardImages>>(null);

function MarkdownImages({
  body,
  post,
  children,
}: {
  body: RefObject<HTMLDivElement | null>;
  post: ImagePost;
  children: ReactNode;
}) {
  const images = useVisibleCardImages(body, post, "markdown");
  return <InlineImages value={images}>{children}</InlineImages>;
}

function InlinePicture({
  node,
  locale,
  clipText,
}: {
  node: Extract<Inline, { kind: "imageDescription" }>;
  locale: Locale;
  clipText?: boolean;
}) {
  const images = useContext(InlineImages);
  const label = node.text || labels[locale].image;
  const description = (
    <PublishedPostLink target={node.target} label={label}>
      {bodyText(label, clipText)}
    </PublishedPostLink>
  );
  const source = node.illustration;
  if (!images || !source) return description;
  return (
    <PublishedCardImage
      key={JSON.stringify([images.postKey, source.markdown])}
      images={images}
      card={0}
      role={source}
      label={label}
      locale={locale}
      description={description}
    />
  );
}

function linkImages(nodes: Inline[]): InlineIllustration[] {
  return nodes.flatMap((node): InlineIllustration[] => {
    if (node.kind === "imageDescription" && node.illustration)
      return [node.illustration];
    return "children" in node ? linkImages(node.children) : [];
  });
}

function inlineNode(
  node: Inline,
  locale: Locale,
  clipText?: boolean,
): React.ReactNode {
  switch (node.kind) {
    case "text":
      return bodyText(node.text, clipText);
    case "hashtag":
      return (
        <PublishedHashtag
          tag={node.text}
          mail={node.mail}
          renderText={clipText ? (text) => bodyText(text, true) : undefined}
        />
      );
    case "mention":
      return <PublishedMention node={node} locale={locale} />;
    case "emoji":
      return node.emoticon ? (
        <PublishedTextEmoticon
          name={node.name}
          literal={node.text}
          quoteSource={node.quoteSource}
          renderText={clipText ? (text) => bodyText(text, true) : undefined}
        />
      ) : (
        <PublishedInlineEmoji name={node.name} literal={node.text} />
      );
    case "formula":
      return <InlineFormula text={node.text.slice(1, -1)} locale={locale} />;
    case "code":
      return <code>{bodyText(node.text, clipText)}</code>;
    case "lineBreak":
      return <br />;
    case "imageDescription":
      return <InlinePicture node={node} locale={locale} clipText={clipText} />;
    case "emphasis":
      return <em>{inlines(node.children, locale, clipText)}</em>;
    case "strong":
      return <strong>{inlines(node.children, locale, clipText)}</strong>;
    case "strike":
      return <del>{inlines(node.children, locale, clipText)}</del>;
    case "linkLabel": {
      const pictures = linkImages(node.children);
      const titles = pictures.map((picture) => picture.title).filter(Boolean);
      return (
        <PublishedPostLink
          illustrated={pictures.length > 0}
          target={node.target}
          label={publishedInlineText(node.children)}
          showAddress={node.showAddress}
          description={titles.join(" · ") || undefined}
        >
          {inlines(node.children, locale, clipText)}
        </PublishedPostLink>
      );
    }
  }
}

function inlines(nodes: Inline[], locale: Locale, clipText?: boolean) {
  return nodes.map((node, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: Document nodes are positional and carry no identity across edits.
    <Fragment key={index}>{inlineNode(node, locale, clipText)}</Fragment>
  ));
}

export function PublishedParagraphText({
  nodes,
  locale,
}: {
  nodes: Inline[];
  locale: Locale;
}) {
  return <span className="published-post">{inlines(nodes, locale)}</span>;
}

type TableBlock = Extract<Block, { kind: "table" }>;
type TableProps = { table: TableBlock; locale: Locale; clipText?: boolean };
const PostReaderOrigin = createContext<ReaderOrigin | null>(null);

function TableGrid({
  table,
  locale,
  limit,
  clipText,
}: TableProps & { limit?: number }) {
  function row(cells: Inline[][], heading: boolean) {
    const Cell = heading ? "th" : "td";
    return (limit === undefined ? cells : cells.slice(0, limit)).map(
      (cell, column) => (
        <Cell
          // biome-ignore lint/suspicious/noArrayIndexKey: A cell is identified by its column.
          key={column}
          scope={heading ? "col" : undefined}
          style={{ textAlign: table.align[column] ?? undefined }}
        >
          {inlines(cell, locale, clipText)}
        </Cell>
      ),
    );
  }
  return (
    <table>
      <thead>
        <tr>{row(table.header, true)}</tr>
      </thead>
      <tbody>
        {(limit === undefined
          ? table.rows
          : table.rows.slice(0, limit - 1)
        ).map((cells, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: Rows follow their authored position.
          <tr key={index}>{row(cells, false)}</tr>
        ))}
      </tbody>
    </table>
  );
}

function InlineTable(props: TableProps) {
  const region = useHorizontalRegion<HTMLDivElement>(
    tableCopy[props.locale].title,
  );
  return (
    <div className="post-table" {...region}>
      <TableGrid {...props} />
    </div>
  );
}

function TablePreview({ table, locale, clipText }: TableProps) {
  const controls = useContext(PublishedReaderWindow);
  const origin = useContext(PostReaderOrigin);
  if (!controls || !origin)
    throw new Error("A mobile table requires its workspace and post");
  const { limit, open, table: viewport } = controls;
  const preview = useRef<HTMLDivElement>(null);
  const { permits, measure: measureMentions } = useDisclosureMentions();
  const opener = useRef<HTMLButtonElement>(null);
  const target = viewport?.button === opener.current ? viewport : undefined;
  // A removed post must close its reader, even if the workspace route stays open.
  useLayoutEffect(() => target?.dismiss, [target]);
  const rows = table.rows.length + 1;
  const columns = useMemo(
    () =>
      table.rows.reduce(
        (n, row) => Math.max(n, row.length),
        table.header.length,
      ),
    [table],
  );
  const hasMoreRows = rows > limit;
  const hasMoreColumns = columns > limit || columns > 5;
  useLayoutEffect(() => {
    const frame = preview.current;
    const area = frame?.firstElementChild;
    const grid = area?.querySelector("table");
    if (!frame || !area || !grid) return;
    const measure = () => {
      const clipsWidth = grid.offsetWidth > area.clientWidth;
      const clipsHeight = grid.offsetHeight > area.clientHeight;
      frame.toggleAttribute("data-more-columns", hasMoreColumns || clipsWidth);
      frame.toggleAttribute("data-more-rows", hasMoreRows || clipsHeight);
      measureMentions(
        grid,
        clipsWidth || clipsHeight ? area.getBoundingClientRect() : undefined,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(grid);
    // Edited cells and resolved names can move within an unchanged grid size.
    const content = new MutationObserver(measure);
    content.observe(grid, {
      attributeFilter: ["class", "hidden", "style", "inert"],
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      content.disconnect();
    };
  }, [hasMoreColumns, hasMoreRows, measureMentions]);
  return (
    <div className="post-table post-table-preview" ref={preview}>
      <div className="post-table-preview-grid">
        <PublishedLinkNavigation.Provider value={null}>
          <PublishedMentionActions value={false}>
            <DisclosureMentionVisibility value={permits}>
              <InlineImages value={null}>
                <TableGrid
                  table={table}
                  locale={locale}
                  limit={limit}
                  clipText={clipText}
                />
              </InlineImages>
            </DisclosureMentionVisibility>
          </PublishedMentionActions>
        </PublishedLinkNavigation.Provider>
      </div>
      <button
        ref={opener}
        className="post-table-open"
        type="button"
        aria-label={tableOpenLabel(locale, rows, columns)}
        aria-haspopup="dialog"
        onClick={({ currentTarget: button }) => {
          button.focus({ preventScroll: true });
          open({
            kind: "table",
            ...origin,
            button,
            locale,
          });
        }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="17"
          height="17"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M14 5h5v5m0-5-6 6m-3 8H5v-5m0 5 6-6" />
        </svg>
      </button>
      {/* The reader keeps the originating account and channel, with its own visible area. */}
      {target &&
        createPortal(
          <DisclosureMentionVisibility value={null}>
            <TableGrid table={table} locale={locale} />
          </DisclosureMentionVisibility>,
          target.element,
        )}
    </div>
  );
}

type ListBlock = Extract<Block, { kind: "list" }>;
type BlockOptions = {
  highlight?: RegExp | null;
  section?: string;
  documentName?: string;
  clipText?: boolean;
  inlineBlocks?: boolean;
};

function ListItem({
  ordinal,
  item,
  loose,
  locale,
  options,
}: {
  ordinal?: number;
  item: ListBlock["items"][number];
  loose: boolean;
  locale: Locale;
  options: BlockOptions;
}) {
  const flow = { ...options, tight: !loose };
  if (item.taskMarker === null)
    return <li value={ordinal}>{blocks(item.blocks, locale, flow)}</li>;
  const first = item.blocks[0];
  const hasLabel = first?.kind === "paragraph" && first.children.length > 0;
  const Paragraph = loose ? "p" : Fragment;
  return (
    <li value={ordinal} className="post-task">
      <Paragraph>
        <label>
          <input
            type="checkbox"
            checked={item.taskMarker !== "[ ]"}
            disabled
            aria-label={hasLabel ? undefined : labels[locale].task}
          />
          {hasLabel && inlines(first.children, locale, options.clipText)}
        </label>
      </Paragraph>
      {blocks(hasLabel ? item.blocks.slice(1) : item.blocks, locale, flow)}
    </li>
  );
}

const headings = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;
function blockNode(
  block: Block,
  locale: Locale,
  options: BlockOptions,
): React.ReactNode {
  const { clipText, inlineBlocks } = options;
  switch (block.kind) {
    case "paragraph":
      return <p>{inlines(block.children, locale, clipText)}</p>;
    case "heading": {
      const Heading = headings[block.level - 1];
      return <Heading>{inlines(block.children, locale, clipText)}</Heading>;
    }
    case "quote":
      return <blockquote>{blocks(block.blocks, locale, options)}</blockquote>;
    case "table":
      return isAndroid && !inlineBlocks ? (
        <TablePreview table={block} locale={locale} clipText={clipText} />
      ) : (
        <InlineTable table={block} locale={locale} clipText={clipText} />
      );
    case "codeBlock":
      return <CodeBlock block={block} locale={locale} options={options} />;
    case "rule":
      return <hr />;
    case "literal":
      return (
        <div className="post-literal">{bodyText(block.text, clipText)}</div>
      );
    case "list": {
      const children = block.items.map((item, index) => (
        <ListItem
          // biome-ignore lint/suspicious/noArrayIndexKey: The ordered document already owns each item's position.
          key={index}
          ordinal={block.start === null ? undefined : block.start + index}
          item={item}
          loose={block.loose}
          locale={locale}
          options={options}
        />
      ));
      const className = block.loose ? "post-loose-list" : undefined;
      return block.start === null ? (
        <ul className={className}>{children}</ul>
      ) : (
        <ol
          start={block.start}
          className={className}
          style={
            {
              "--post-list-digits": `${String(block.start + children.length - 1).length}ch`,
            } as CSSProperties
          }
        >
          {children}
        </ol>
      );
    }
  }
}
function blocks(
  nodes: Block[],
  locale: Locale,
  { tight, ...options }: BlockOptions & { tight?: boolean } = {},
) {
  return nodes.map((node, index) => {
    if (options.documentName && node.kind === "heading")
      options = { ...options, section: publishedInlineText(node.children) };
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: The ordered document already owns each block's position.
      <Fragment key={index}>
        {tight && node.kind === "paragraph"
          ? inlines(node.children, locale, options.clipText)
          : blockNode(node, locale, options)}
      </Fragment>
    );
  });
}

const cardLabel = {
  en: (index: number, count: number) => `card ${index + 1} of ${count}`,
  ru: (index: number, count: number) => `карточка ${index + 1} из ${count}`,
};

function CardFields({
  fields,
  locale,
}: {
  fields: ReturnType<typeof integrationCardFields>;
  locale: Locale;
}) {
  return (
    <dl className="published-card-fields">
      {fields.map((field, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: Fields have authored order and no server ID.
          key={index}
          data-paired={field.paired || undefined}
          data-published-card-part={`field-${index}`}
        >
          <dt>{field.title}</dt>
          <dd>{blocks(field.blocks, locale)}</dd>
        </div>
      ))}
    </dl>
  );
}

function PublishedIntegrationCard({
  controls,
  card,
  index,
  count,
  locale,
  images,
}: {
  card: IntegrationCard;
  index: number;
  count: number;
  locale: Locale;
  controls?: ReactNode;
  images: ReturnType<typeof useVisibleCardImages>;
}) {
  const navigation = useContext(PublishedLinkNavigation);
  const inlineMath = useContext(MarkdownMath) === "inline";
  const pretext = visibleMessageBlocks(card.pretext, inlineMath);
  const hasIntroduction = pretext.length > 0;
  const author = card.authorName?.trim();
  const heading = integrationCardHeading(card);
  const body = integrationCardBody(card, inlineMath);
  const footer = card.footer?.trim()
    ? compactPostText(publishedPostDocument({ message: card.footer }))
    : undefined;
  const fields = integrationCardFields(card, inlineMath);
  const color =
    card.color && /^#[a-f\d]{6}$/iu.test(card.color) ? card.color : undefined;
  const label = heading.text || cardLabel[locale](index, count);
  function slot(role: "image" | "thumbnail" | "authorIcon" | "footerIcon") {
    const resource = card[role];
    return (
      images &&
      resource && (
        <PublishedCardImage
          key={JSON.stringify([images.postKey, resource.url])}
          images={images}
          card={index}
          role={role}
          hint={resource.metadata}
          label={label}
          locale={locale}
        />
      )
    );
  }
  const authorIcon = slot("authorIcon");
  const footerIcon = slot("footerIcon");
  const thumbnail = slot("thumbnail");
  const image = slot("image");
  const framed = Boolean(
    author ||
      heading.text ||
      body.visible ||
      fields.length ||
      footer?.text ||
      authorIcon ||
      thumbnail ||
      image ||
      footerIcon ||
      controls,
  );
  if (!hasIntroduction && !framed) return null;
  return (
    <div
      data-published-card-origin=""
      data-published-card-framed={framed ? "" : undefined}
      ref={(node) => {
        if (node)
          registerPublishedCard(node, {
            card,
            heading: heading.nodes,
            introduction: hasIntroduction ? pretext : [],
            body: body.visible ? body.blocks : [],
            fields,
            color,
            serverUrl: navigation?.serverUrl,
          });
      }}
    >
      {hasIntroduction && (
        <div
          className="published-card-pretext"
          data-published-card-part="pretext"
        >
          {blocks(pretext, locale)}
        </div>
      )}
      {framed && (
        <div
          className="published-integration-card"
          data-published-card={index}
          data-published-disclosure=""
          style={color ? { borderInlineStartColor: color } : undefined}
        >
          {(author || authorIcon) && (
            <div
              className="published-card-author"
              data-published-card-part="author"
            >
              {authorIcon}
              {author && (
                <PublishedPostLink
                  target={publishedLinkTarget(card.authorLink ?? "")}
                  label={author}
                >
                  {author}
                </PublishedPostLink>
              )}
            </div>
          )}
          <IntegrationCardDisclosure
            locale={locale}
            label={label}
            heading={
              heading.text && (
                <h3
                  className="published-integration-card-title"
                  data-published-card-part="title"
                >
                  {inlines(heading.nodes, locale)}
                </h3>
              )
            }
            thumbnail={thumbnail}
            image={image}
            fields={
              fields.length ? (
                <CardFields fields={fields} locale={locale} />
              ) : undefined
            }
            controls={controls}
            footer={
              footer?.text ? (
                <PublishedCompactText content={footer} interactive={locale} />
              ) : undefined
            }
            footerIcon={footerIcon}
          >
            {body.visible
              ? blocks(body.blocks, locale, { clipText: true })
              : undefined}
          </IntegrationCardDisclosure>
        </div>
      )}
    </div>
  );
}

export const PublishedPostCards = memo(function PublishedPostCards({
  cards,
  mentionProfiles,
  post,
  personal,
  locale,
  authorName,
  inThread,
}: {
  cards: readonly IntegrationCard[];
  mentionProfiles?: MentionProfiles | null;
  post?: Parameters<typeof useVisibleCardImages>[1];
  personal?: {
    postId: string;
    channelId: string;
    updatedAt: number;
    commands?: Parameters<typeof usePublishedCardButtons>[2];
  };
  locale: Locale;
} & ReaderOrigin) {
  const host = useRef<HTMLDivElement>(null);
  const images = useVisibleCardImages(host, post, cards);
  const buttons = usePublishedCardButtons(
    personal?.commands
      ? {
          id: personal.postId,
          channelId: personal.channelId,
          updateAt: personal.updatedAt,
          cards,
        }
      : post,
    locale,
    personal?.commands,
  );
  const inherited = useContext(PublishedMentionProfiles);
  return (
    <PostReaderOrigin value={{ authorName, inThread }}>
      <PublishedMentionProfiles
        value={mentionProfiles === undefined ? inherited : mentionProfiles}
      >
        <div className="published-post published-post-cards" ref={host}>
          {cards.map((card, index) =>
            card.linkPreview && post ? (
              <MessageLinkPreview
                key={card.linkPreview.kind}
                images={images}
                post={post}
                card={card}
                language={locale}
              />
            ) : (
              <PublishedIntegrationCard
                controls={buttons.controls(card)}
                // biome-ignore lint/suspicious/noArrayIndexKey: The server orders cards and supplies no identity across edits.
                key={index}
                card={card}
                index={index}
                count={cards.length}
                locale={locale}
                images={images}
              />
            ),
          )}
          {buttons.note}
        </div>
      </PublishedMentionProfiles>
    </PostReaderOrigin>
  );
});

export const PublishedPostBody = memo(function PublishedPostBody({
  message,
  source,
  mentionProfiles,
  highlight,
  locale,
  authorName,
  inThread,
  inlineBlocks,
  documentName,
  documentSpacing,
  quoteVersion,
  imagePost,
}: {
  documentName?: string;
  documentSpacing?: boolean;
  imagePost?: ImagePost;
  quoteVersion?: number;
  message: string;
  source?: Parameters<typeof publishedPostDocument>[0];
  mentionProfiles?: MentionProfiles | null;
  highlight?: RegExp | null;
  locale: Locale;
  inlineBlocks?: boolean;
} & ReaderOrigin) {
  const channelMentions =
    source?.message === message ? source.channelMentions : undefined;
  const inlineMath = useContext(MarkdownMath) === "inline";
  // biome-ignore lint/correctness/useExhaustiveDependencies: The post is a cache key shared with mention discovery. Syntax depends on the text and channel mentions.
  const document = useMemo(
    () =>
      publishedPostDocument(
        (message.includes("@") || channelMentions) &&
          source?.message === message
          ? source
          : { message },
        "channels",
        inlineMath,
      ),
    [message, channelMentions, inlineMath],
  );
  const body = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (
      !highlight ||
      !document.length ||
      !body.current ||
      !globalThis.CSS?.highlights ||
      typeof Highlight === "undefined"
    )
      return;
    const root = body.current;
    const pattern = highlight;
    const active = new Highlight();
    function clear() {
      if (CSS.highlights.get(searchHighlightName) === active)
        CSS.highlights.delete(searchHighlightName);
    }
    function update() {
      active.clear();
      for (const range of searchPostRanges(root, pattern)) active.add(range);
      if (active.size) CSS.highlights.set(searchHighlightName, active);
      else clear();
    }
    update();
    // Resolving an emoji can replace a text node while the search result stays open.
    const observer = new MutationObserver(update);
    observer.observe(root, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => {
      observer.disconnect();
      clear();
    };
  }, [document, highlight]);
  if (!document.length) return null;
  const messageBody = (
    <div
      className="published-post"
      data-document-spacing={documentSpacing ? "" : undefined}
      data-quote-version={quoteVersion}
      ref={body}
    >
      {blocks(document, locale, { inlineBlocks, documentName, highlight })}
    </div>
  );
  const contents =
    imagePost && message.includes("![") ? (
      <MarkdownImages post={imagePost} body={body}>
        {messageBody}
      </MarkdownImages>
    ) : (
      messageBody
    );
  const profiles = mentionProfiles;
  return (
    <PostReaderOrigin value={{ authorName, inThread }}>
      {profiles === undefined ? (
        contents
      ) : (
        <PublishedMentionProfiles value={profiles}>
          {contents}
        </PublishedMentionProfiles>
      )}
    </PostReaderOrigin>
  );
});
