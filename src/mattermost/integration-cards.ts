import {
  type Post,
  type PostMetadata,
  PostMetadataEmbedsInnerTypeEnum,
} from "../../vendor/mattermost/index.js";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

type IntegrationCardField = Readonly<{
  title?: string;
  value?: string;
  short: boolean;
}>;

type IntegrationCardImage = Readonly<{
  url: string;
  metadata?: Readonly<{
    width: number;
    height: number;
    format?: string;
    frameCount?: number;
  }>;
}>;

type CardActionBase = Readonly<{ id: string; name: string; disabled: boolean }>;
type CardAction = CardActionBase &
  (
    | Readonly<{ kind: "button"; style?: string; tooltip?: string }>
    | Readonly<{
        kind: "options";
        options: readonly Readonly<{ text: string; value: string }>[];
        defaultOption?: string;
      }>
    | Readonly<{ kind: "users" | "channels" }>
  );

export type LinkPreview =
  | { kind: "image" }
  | { kind: "opengraph"; href: string }
  | {
      kind: "permalink";
      postId: string;
      channelId: string;
      team: string;
      channelName: string;
      channelType: string;
    };
export type IntegrationCard = Readonly<{
  linkPreview?: LinkPreview;
  fallback?: string;
  color?: string;
  pretext?: string;
  authorName?: string;
  authorLink?: string;
  authorIcon?: IntegrationCardImage;
  title?: string;
  titleLink?: string;
  text?: string;
  fields: readonly IntegrationCardField[];
  actions?: readonly CardAction[];
  image?: IntegrationCardImage;
  thumbnail?: IntegrationCardImage;
  footer?: string;
  footerIcon?: IntegrationCardImage;
}>;

export type EmbedCoverage = "complete" | "partial";
export type CardRevision = Readonly<{ updateAt: number; dispatch: number }>;
export function compareCardRevisions(a?: CardRevision, b?: CardRevision) {
  if (!a || !b) return Number(Boolean(a)) - Number(Boolean(b));
  return a.updateAt - b.updateAt || a.dispatch - b.dispatch;
}

export type CardSnapshot = CardRevision &
  Readonly<{ cards: readonly IntegrationCard[] }>;
const emptyCards: readonly IntegrationCard[] = Object.freeze([]);

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
}

function sourceText(value: unknown) {
  if (typeof value === "string" && value !== "") return value;
}

function records(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return;
  return value.flatMap<Record<string, unknown>>((item) => record(item) ?? []);
}

function attachmentRecords(post: Pick<Post, "props">) {
  return records(record(post.props)?.attachments);
}

// WebApp resolves status names and theme colors before considering hex colors.
// https://github.com/mattermost/mattermost/blob/v12.1.0/webapp/channels/src/packages/mattermost-redux/src/selectors/entities/preferences.ts
const buttonColors = new Set([
  "default",
  "primary",
  "success",
  "good",
  "warning",
  "danger",
  "sidebarBg",
  "sidebarText",
  "sidebarUnreadText",
  "sidebarTextHoverBg",
  "sidebarTextActiveBorder",
  "sidebarTextActiveColor",
  "sidebarHeaderBg",
  "sidebarTeamBarBg",
  "sidebarHeaderTextColor",
  "onlineIndicator",
  "awayIndicator",
  "dndIndicator",
  "mentionBg",
  "mentionBj",
  "mentionColor",
  "centerChannelBg",
  "centerChannelColor",
  "newMessageSeparator",
  "linkColor",
  "buttonBg",
  "buttonColor",
  "errorTextColor",
  "mentionHighlightBg",
  "mentionHighlightLink",
]);

function cardAction(raw: Record<string, unknown>): CardAction | undefined {
  const id = sourceText(raw.id);
  const name = sourceText(raw.name);
  if (!id || !/^[a-zA-Z0-9_-]+$/u.test(id) || !name?.trim()) return;

  const base = { id, name, disabled: raw.disabled === true };
  if (raw.type === "select") {
    const source = raw.data_source;
    if (source === "users" || source === "channels")
      return { ...base, kind: source };
    if (source !== undefined && source !== "") return;
    const options = (records(raw.options) ?? []).flatMap((item) => {
      const text = sourceText(item.text);
      const value = sourceText(item.value);
      return text && value ? [{ text, value }] : [];
    });
    if (options.length === 0) return;
    const defaultOption = options.find(
      (item) => item.value === raw.default_option,
    )?.value;
    return { ...base, kind: "options", options, defaultOption };
  }
  // Legacy buttons can omit the type. Don't turn a new control into a button.
  if (raw.type !== undefined && raw.type !== "" && raw.type !== "button")
    return;
  const style = sourceText(raw.style);
  return {
    ...base,
    kind: "button",
    style:
      style &&
      (buttonColors.has(style) || /^#(?:[0-9a-fA-F]{3}){1,2}$/u.test(style))
        ? style
        : undefined,
    tooltip: sourceText(raw.tooltip),
  };
}

// Post.Attachments decodes each complete attachment into a Go struct before
// GetAction searches for an ID. A type mismatch invalidates the whole group,
// whereas absent fields, null pointers and unknown fields are permitted.
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/post.go#L1338-L1370
function stringFields(item: Record<string, unknown>, keys: string[]) {
  return keys.every(
    (key) => item[key] == null || typeof item[key] === "string",
  );
}
function objectList(
  value: unknown,
  accepts: (item: Record<string, unknown>) => boolean,
) {
  return (
    value == null ||
    (Array.isArray(value) &&
      value.every((item) => item === null || (record(item) && accepts(item))))
  );
}
// SlackCompatibleBool.UnmarshalJSON accepts both literal and quoted booleans.
// Explicit null is invalid here, unlike an omitted field.
function decodableShort(value: unknown) {
  return (
    value === undefined ||
    typeof value === "boolean" ||
    (typeof value === "string" && /^(?:true|false)$/iu.test(value))
  );
}
function decodableAttachment(item: Record<string, unknown>) {
  return (
    // This int64 is never used as a key. The largest int64 rounds to 2**63
    // when the response is decoded as a JavaScript number.
    (item.id == null ||
      (typeof item.id === "number" &&
        Number.isInteger(item.id) &&
        Math.abs(item.id) <= 2 ** 63)) &&
    stringFields(item, [
      "fallback",
      "color",
      "pretext",
      "author_name",
      "author_link",
      "author_icon",
      "title",
      "title_link",
      "text",
      "image_url",
      "thumb_url",
      "footer",
      "footer_icon",
    ]) &&
    objectList(
      item.fields,
      (field) => stringFields(field, ["title"]) && decodableShort(field.short),
    ) &&
    objectList(item.actions, (action) => {
      const integration = record(action.integration);
      return (
        stringFields(action, [
          "id",
          "name",
          "type",
          "style",
          "tooltip",
          "data_source",
          "default_option",
          "cookie",
        ]) &&
        (action.disabled == null || typeof action.disabled === "boolean") &&
        (action.integration == null ||
          Boolean(
            integration &&
              stringFields(integration, ["url"]) &&
              (integration.context == null || record(integration.context)),
          )) &&
        objectList(action.options, (option) =>
          stringFields(option, ["text", "value"]),
        )
      );
    })
  );
}

// Mattermost resolves the first matching ID across the entire post, even if
// that action is malformed or invisible here. Never offer an ambiguous ID.
function postActionGroups(attachments: Record<string, unknown>[]) {
  const counts = new Map<string, number>();
  const groups = attachments.map((attachment) =>
    attachment.actions && decodableAttachment(attachment)
      ? (records(attachment.actions) ?? [])
      : [],
  );
  for (const group of groups) {
    for (const { id } of group) {
      if (typeof id === "string") counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return groups.map((group) => {
    const actions = group.flatMap((raw) => {
      const action = cardAction(raw);
      return action && counts.get(action.id) === 1 ? [action] : [];
    });
    return actions.length ? actions : undefined;
  });
}

function cardFields(value: unknown): readonly IntegrationCardField[] {
  const fields: IntegrationCardField[] = [];
  for (const field of records(value) ?? []) {
    const title = sourceText(field.title);
    // Web clients stringify numeric values. Keep text in its authored form for Markdown.
    const text =
      typeof field.value === "number" && Number.isFinite(field.value)
        ? String(field.value)
        : sourceText(field.value);
    if (title !== undefined || text !== undefined)
      fields.push({ title, value: text, short: field.short === true });
  }
  return fields;
}

function cardImage(
  value: unknown,
  images: PostMetadata["images"],
): IntegrationCardImage | undefined {
  const url = sourceText(value);
  if (!url) return undefined;
  const image = images && Object.hasOwn(images, url) ? images[url] : undefined;
  if (!isMattermostTime(image?.width, 1) || !isMattermostTime(image?.height, 1))
    return { url };
  return {
    url,
    metadata: {
      width: image.width,
      height: image.height,
      format: sourceText(image.format),
      frameCount: isMattermostTime(image.frameCount, 0)
        ? image.frameCount
        : undefined,
    },
  };
}

export type CardExcerptSource = Pick<
  IntegrationCard,
  "title" | "titleLink" | "text"
>;

function excerptSource(card: Record<string, unknown>): CardExcerptSource {
  const titleLink = sourceText(card.title_link);
  return {
    title: sourceText(card.title),
    text: sourceText(card.text),
    ...(titleLink && { titleLink }),
  };
}

function cardText(card: Record<string, unknown>) {
  return {
    pretext: sourceText(card.pretext),
    ...excerptSource(card),
    footer: sourceText(card.footer),
  };
}

/** Use authored card text before display conversion of numeric values. */
export function integrationCardMentionTexts(post: Pick<Post, "props">) {
  return (attachmentRecords(post) ?? []).flatMap((card) => {
    const { pretext, title, text, footer } = cardText(card);
    return [
      pretext,
      title,
      text,
      footer,
      ...(records(card.fields) ?? []).flatMap((field) => [
        sourceText(field.title),
        sourceText(field.value),
      ]),
    ].filter((value) => value !== undefined);
  });
}

/** The thread list sends these display fields even when the root has no embed metadata. */
export function threadCardExcerpts(
  post: Post,
): CardExcerptSource[] | undefined {
  return attachmentRecords(post)?.map(excerptSource);
}

function linkCard(post: Post): IntegrationCard | undefined {
  const embed = post.metadata?.embeds?.[0];
  if (!embed) return;
  const props = record(post.props);
  if (props?.remove_link_preview === "true") return;
  const data = record(embed.data);
  if (embed.type === "image" && embed.url)
    return {
      linkPreview: { kind: "image" },
      fields: [],
      image: cardImage(embed.url, post.metadata?.images),
    };
  if (embed.type === "opengraph" && data && embed.url) {
    const href = sourceText(data.url) ?? embed.url;
    // The expanded site card draws up to 450 × 320 CSS pixels. Match the native grant selection at 2× density.
    let bestDistance = Infinity,
      image: IntegrationCardImage | undefined;
    for (const entry of records(data.images) ?? []) {
      const candidate = cardImage(
        sourceText(entry.secure_url) ?? entry.url,
        post.metadata?.images,
      );
      if (!candidate) continue;
      const dimension = (n: unknown, known: number | undefined) =>
        Number(n) || known || -1;
      const distance = Math.hypot(
        dimension(entry.width, candidate.metadata?.width) - 900,
        dimension(entry.height, candidate.metadata?.height) - 640,
      );
      if (distance < bestDistance) {
        const width = dimension(entry.width, candidate.metadata?.width);
        const height = dimension(entry.height, candidate.metadata?.height);
        image =
          width > 0 &&
          height > 0 &&
          Number.isSafeInteger(width) &&
          Number.isSafeInteger(height)
            ? {
                ...candidate,
                metadata: { ...candidate.metadata, width, height },
              }
            : candidate;
        bestDistance = distance;
      }
    }
    return {
      linkPreview: { kind: "opengraph", href },
      title: sourceText(data.title) ?? href,
      authorName: sourceText(data.site_name),
      text: sourceText(data.description),
      fields: [],
      image,
    };
  }
  if (
    embed.type === "permalink" &&
    data &&
    isMattermostId(data.post_id) &&
    isMattermostId(data.channel_id) &&
    data.post_id !== post.id &&
    (sourceText(data.team_name) ||
      ["D", "G"].includes(String(data.channel_type)))
  ) {
    return {
      fields: [],
      linkPreview: {
        kind: "permalink",
        postId: data.post_id,
        channelId: data.channel_id,
        team: sourceText(data.team_name) ?? "",
        channelName: sourceText(data.channel_display_name) ?? "",
        channelType: sourceText(data.channel_type) ?? "",
      },
    };
  }
}

/** A read without complete embed metadata can leave the card list unobserved. */
export function receivedIntegrationCards(
  post: Post,
  coverage: "complete",
): readonly IntegrationCard[];
export function receivedIntegrationCards(
  post: Post,
  coverage: EmbedCoverage,
): readonly IntegrationCard[] | undefined;
export function receivedIntegrationCards(post: Post, coverage: EmbedCoverage) {
  if (
    post.metadata?.embeds?.[0]?.type !==
    PostMetadataEmbedsInnerTypeEnum.MessageAttachment
  ) {
    const card = linkCard(post);
    return card ? [card] : coverage === "complete" ? emptyCards : undefined;
  }

  return receivedAttachmentCards(attachmentRecords(post), post.metadata.images);
}

export function receivedAttachmentCards(
  attachments: Record<string, unknown>[] | undefined,
  images?: PostMetadata["images"],
): readonly IntegrationCard[] {
  if (!attachments?.length) return emptyCards;
  const cards: IntegrationCard[] = [];
  const groups = postActionGroups(attachments);
  for (const [index, card] of attachments.entries()) {
    cards.push({
      actions: groups[index],
      fallback: sourceText(card.fallback),
      color: sourceText(card.color),
      authorName: sourceText(card.author_name),
      authorLink: sourceText(card.author_link),
      authorIcon: cardImage(card.author_icon, images),
      ...cardText(card),
      fields: cardFields(card.fields),
      image: cardImage(card.image_url, images),
      thumbnail: cardImage(card.thumb_url, images),
      footerIcon: cardImage(card.footer_icon, images),
    });
  }
  return cards;
}
