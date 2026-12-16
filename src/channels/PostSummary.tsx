import { memo, useMemo } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import {
  useAccountHourCycle,
  useAccountTimeZone,
} from "./display-preferences.ts";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import { attachmentExcerpt } from "./post-attachment-cards.ts";
import { publishedPostPreview } from "./published-post-summary.ts";
import { threadInboxCopy } from "./thread-inbox-copy.ts";
import type { ThreadInboxRow } from "./use-workspace-thread-inbox.ts";
export const PostSummary = memo(function PostSummary({
  post,
  locale,
}: {
  post: Pick<
    NonNullable<ThreadInboxRow["post"]>,
    "cards" | "message" | "attachments" | "excerptCards"
  >;
  locale: EntryLanguage;
}) {
  const value = useMemo(
    () =>
      publishedPostPreview(
        {
          message: post.message,
          cards: post.cards ?? post.excerptCards,
        },
        { boldHeadings: true },
      ),
    [post],
  );
  return (
    <span className="inbox-excerpt panel-text--body">
      {value?.text ? (
        <PublishedCompactText content={value} resolveMentions />
      ) : (
        (value === undefined && attachmentExcerpt(post.attachments, locale)) ||
        threadInboxCopy[locale].post
      )}
    </span>
  );
});

export function useSummaryDates(locale: EntryLanguage) {
  const hourCycle = useAccountHourCycle();
  const timeZone = useAccountTimeZone();
  const dates = useMemo(
    () => ({
      day: new Intl.DateTimeFormat(locale, {
        month: "short",
        day: "numeric",
        timeZone,
      }),
      time: new Intl.DateTimeFormat(locale, {
        hour: "numeric",
        minute: "2-digit",
        hourCycle,
        timeZone,
      }),
      dayKey: new Intl.DateTimeFormat("sv-SE", {
        timeZone,
        dateStyle: "short",
      }),
    }),
    [hourCycle, locale, timeZone],
  );
  return dates;
}
