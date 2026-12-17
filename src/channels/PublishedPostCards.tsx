import { memo, type ReactNode, useContext, useRef } from "react";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import { IntegrationCardDisclosure } from "./IntegrationCardDisclosure.tsx";
import { MessageLinkPreview } from "./MessageLinkPreview.tsx";
import { usePublishedCardButtons } from "./PublishedCardButtons.tsx";
import {
  PublishedCardImage,
  useVisibleCardImages,
} from "./PublishedCardImages.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import { MarkdownMath } from "./PublishedFormula.tsx";
import {
  type MentionProfiles,
  PublishedMentionProfiles,
} from "./PublishedMention.tsx";
import { blocks, inlines, PostReaderOrigin } from "./PublishedPostBody.tsx";
import {
  PublishedLinkNavigation,
  PublishedPostLink,
} from "./PublishedPostLink.tsx";
import type { ReaderOrigin } from "./PublishedReaderWindow.tsx";
import { publishedLinkTarget } from "./published-link-target.ts";
import { publishedPostDocument } from "./published-post-document.ts";
import { compactPostText } from "./published-post-excerpt.ts";
import {
  integrationCardBody,
  integrationCardFields,
  integrationCardHeading,
  visibleMessageBlocks,
} from "./published-post-summary.ts";
import { registerPublishedCard } from "./published-reading-history.ts";

type Locale = "en" | "ru";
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
