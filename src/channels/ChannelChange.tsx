import { type ReactNode, useMemo, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type ChannelEventDetails,
  channelChangeField,
} from "../mattermost/channel-event-details.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import {
  PublishedParagraphText,
  PublishedPostBody,
} from "./PublishedPostBody.tsx";
import {
  publishedInlineText,
  publishedPostDocument,
} from "./published-post-document.ts";
import { useDisclosureTransition } from "./reading-disclosure.ts";
import { useStandardEmojiLookup } from "./standard-emoji-lookup.ts";

const labels = {
  ru: {
    displayname: "Название канала",
    header: "Заголовок",
    purpose: "Описание",
    before: "Было",
    after: "Стало",
    added: { header: "Заголовок добавлен", purpose: "Описание добавлено" },
    changed: { header: "Заголовок изменён", purpose: "Описание изменено" },
    removed: { header: "Заголовок удалён", purpose: "Описание удалено" },
  },
  en: {
    displayname: "Channel renamed",
    header: "Header",
    purpose: "Description",
    before: "Before",
    after: "After",
    added: { header: "Header added", purpose: "Description added" },
    changed: { header: "Header changed", purpose: "Description changed" },
    removed: { header: "Header removed", purpose: "Description removed" },
  },
};

function useField(
  message: string,
  channelMentions: LocalPost["channelMentions"],
  findEmoji: ReturnType<typeof useStandardEmojiLookup>,
) {
  return useMemo(() => {
    const source = { message, channelMentions };
    const blocks = publishedPostDocument(source);
    const first = blocks[0];
    const inline =
      blocks.length === 1 &&
      first.kind === "paragraph" &&
      !/[\r\n\u2028\u2029]/u.test(message) &&
      /^[^\r\n\u2028\u2029]{1,80}$/u.test(
        publishedInlineText(first.children, findEmoji),
      )
        ? first.children
        : undefined;
    return { source, inline };
  }, [message, channelMentions, findEmoji]);
}

export function ChannelChange({
  post,
  change,
  locale,
  children,
  authorName,
  inThread,
}: {
  post: LocalPost;
  change: Extract<ChannelEventDetails, { kind: "change" }>;
  locale: EntryLanguage;
  children: ReactNode;
  authorName: string;
  inThread?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const transition = useDisclosureTransition(expanded, setExpanded);
  const field = channelChangeField(post.type);
  const text = labels[locale];
  const findEmoji = useStandardEmojiLookup();
  const before = useField(change.before, post.channelMentions, findEmoji);
  const after = useField(change.after, post.channelMentions, findEmoji);
  if (!field) throw new Error("Missing channel field for change event");
  if (field === "displayname")
    return (
      <>
        {text.displayname}: «<bdi>{change.before}</bdi>» → «
        <bdi>{change.after}</bdi>» · {children}
      </>
    );
  if (before.inline && after.inline)
    return (
      <>
        {text[field]}: «
        <bdi>
          <PublishedParagraphText nodes={before.inline} locale={locale} />
        </bdi>
        » → «
        <bdi>
          <PublishedParagraphText nodes={after.inline} locale={locale} />
        </bdi>
        » · {children}
      </>
    );

  function version(
    side: "before" | "after",
    { source }: ReturnType<typeof useField>,
  ) {
    if (!source.message) return null;
    return (
      <section
        aria-label={text[side]}
        className="system-event__version"
        data-version={side}
      >
        <strong>{text[side]}</strong>
        <PublishedPostBody
          message={source.message}
          source={source}
          locale={locale}
          authorName={authorName}
          inThread={inThread}
        />
      </section>
    );
  }
  const action = !change.before
    ? text.added
    : change.after
      ? text.changed
      : text.removed;
  return (
    <>
      <button
        type="button"
        className="system-event__link reading-disclosure-action"
        aria-expanded={expanded}
        {...transition}
      >
        {action[field]}
      </button>{" "}
      · {children}
      {expanded && version("before", before)}
      {expanded && version("after", after)}
    </>
  );
}
