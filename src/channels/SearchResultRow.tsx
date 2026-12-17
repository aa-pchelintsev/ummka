import { Fragment, useContext, useId, useMemo } from "react";
import type { FileInfo } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import type { ReceivedResultPost } from "../mattermost/received-result-post.ts";
import { AttachmentWindow } from "./attachment-window.ts";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import { DisplayPreferences } from "./display-preferences.ts";
import { MessageAuthorAvatar } from "./MessageAuthorAvatar.tsx";
import { PostExcerptAction } from "./PostExcerptAction.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import {
  ChannelFilePreview,
  type FilePreviewList,
} from "./PublishedAttachments.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import {
  type MentionProfiles,
  PublishedMentionProfiles,
  publishedPersonMentionLabel,
} from "./PublishedMention.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { firstGrapheme } from "./profile-initials.ts";
import {
  type CompactPostText,
  compactTextRange,
} from "./published-post-excerpt.ts";
import { ResultIcon } from "./ResultIcon.tsx";
import type { SearchAccount } from "./SearchDialog.tsx";
import { searchCopy } from "./search-copy.ts";
import { markedText, searchPostFragment } from "./search-result-text.ts";

const shortDate = {
  en: new Intl.DateTimeFormat("en", { day: "numeric", month: "short" }),
  ru: new Intl.DateTimeFormat("ru", { day: "numeric", month: "short" }),
};

function resultDate(timestamp: number | undefined) {
  const date = new Date(timestamp ?? 0);
  return timestamp && Number.isFinite(date.getTime()) ? date : null;
}

function searchPartLabel(
  part: ReturnType<typeof markedText>[number],
  content: CompactPostText | undefined,
  profiles: MentionProfiles | null,
) {
  if (!profiles || !content || part.ellipsis) return part.text;
  let label = "";
  for (const run of compactTextRange(
    content,
    part.start,
    part.start + part.text.length,
  )) {
    const person =
      run.token?.kind === "mention"
        ? publishedPersonMentionLabel(run.token, profiles)
        : undefined;
    label += person ? person.name + person.punctuation : run.text;
  }
  return label;
}

function Highlight({
  parts,
  content,
}: {
  parts: ReturnType<typeof markedText>;
  content?: CompactPostText;
}) {
  return parts.map(({ start, text, match, ellipsis }) => {
    const child =
      content && !ellipsis ? (
        <PublishedCompactText
          key={start}
          content={content}
          hashtagLinks
          resolveMentions
          start={start}
          end={start + text.length}
        />
      ) : (
        text
      );
    return match ? (
      <mark key={start}>{child}</mark>
    ) : (
      <Fragment key={start}>{child}</Fragment>
    );
  });
}

type ResultContext = {
  formatDate?: (at: Date) => string;
  profile?: ProfileAvatarIdentity;
  author?: string;
  channel?: string;
  language: EntryLanguage;
};
type Open = (button: HTMLButtonElement) => void;

export function SearchPostResult({
  row,
  author,
  profile,
  channel,
  language,
  formatDate = shortDate[language].format,
  pattern,
  matches,
  online,
  restored,
  open,
}: ResultContext & {
  row: ReceivedResultPost & { id: string };
  pattern: (matches: readonly string[] | undefined) => RegExp | null;
  matches?: readonly string[];
  online: boolean;
  restored: boolean;
  open: Open;
}) {
  const id = useId();
  const text = searchCopy[language];
  const profiles = useContext(PublishedMentionProfiles);
  const textEmoticons =
    useContext(DisplayPreferences)?.renderEmoticons !== false;
  const { content, parts } = useMemo(
    () => searchPostFragment(row, pattern(matches), language, textEmoticons),
    [row, pattern, matches, language, textEmoticons],
  );
  const label =
    parts.map((part) => searchPartLabel(part, content, profiles)).join("") ||
    text.attachment;
  const date = resultDate(row.createAt);
  const where = [channel, row.rootId && text.threadReply]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="search-result-row">
      <PostExcerptAction
        postId={row.id}
        className="search-result-card search-open-result"
        current={restored}
        disabled={!online}
        open={open}
        search={{ label, description: id }}
      >
        <MessageAuthorAvatar
          className="search-result-avatar"
          known={Boolean(author)}
          post={row}
          profile={author ? profile : undefined}
          language={language}
        >
          <ProfileAvatar profile={author ? profile : undefined}>
            {author ? (
              firstGrapheme(author.trim()).toLocaleUpperCase()
            ) : (
              <ResultIcon name="member" />
            )}
          </ProfileAvatar>
        </MessageAuthorAvatar>
        <span className="search-result-main">
          <span className="search-result-byline" id={id}>
            <strong>
              <CustomStatusName
                person={author ? profile : undefined}
                language={language}
              >
                <bdi>{author || text.member}</bdi>
              </CustomStatusName>
            </strong>
            {date && (
              <time data-post-timestamp="" dateTime={date.toISOString()}>
                {formatDate(date)}
              </time>
            )}
            {where && (
              <small>
                <bdi>{where}</bdi>
              </small>
            )}
          </span>
          <span className="search-result-excerpt" dir="auto">
            {parts.length ? (
              <Highlight parts={parts} content={content} />
            ) : (
              text.attachment
            )}
          </span>
        </span>
      </PostExcerptAction>
    </li>
  );
}

export function SearchFileResult({
  row,
  author,
  channel,
  language,
  formatDate = shortDate[language].format,
  pattern,
  online,
  restored,
  open,
  cancelOpening,
  readFile,
  list,
}: ResultContext & {
  list: FilePreviewList;
  cancelOpening: () => void;
  readFile: SearchAccount["readChannelFile"];
  row: Omit<FileInfo, "postId"> & { id: string; postId: string | null };
  pattern: RegExp | null;
  online: boolean;
  restored: boolean;
  open: Open;
}) {
  const id = useId();
  const previewRow = list.id + row.id;
  const viewer = useContext(AttachmentWindow);
  const text = searchCopy[language];
  const name =
    typeof row.name === "string" && row.name.trim() ? row.name : text.unnamed;
  const where = [author, channel].filter(Boolean).join(" · ");
  const date = resultDate(row.createAt);
  return (
    <li
      className="search-result-row search-file-result"
      aria-current={restored || undefined}
    >
      <button
        type="button"
        disabled={!viewer?.canOpenFile(row)}
        className="search-result-card search-file-open"
        id={previewRow}
        data-search-place={row.id + ":name"}
        aria-label={name}
        aria-describedby={
          [where && id, date && id + "-date"].filter(Boolean).join(" ") ||
          undefined
        }
        onClick={(event) => {
          if (!viewer) return;
          cancelOpening();
          viewer.open(previewRow, row.id, event.currentTarget);
        }}
      >
        <ResultIcon
          name={
            typeof row.mimeType === "string" &&
            row.mimeType.startsWith("image/")
              ? "image"
              : "file"
          }
        />
        <span className="search-result-main">
          <strong data-tooltip={name} data-tooltip-overflow="">
            <bdi>
              <Highlight parts={markedText(name, pattern)} />
            </bdi>
          </strong>
          {where && (
            <small id={id}>
              <bdi>{where}</bdi>
            </small>
          )}
        </span>
        {date && (
          <time id={`${id}-date`} dateTime={date.toISOString()}>
            {formatDate(date)}
          </time>
        )}
      </button>
      {row.postId && (
        <button
          type="button"
          className="search-file-jump"
          data-search-result={row.id}
          aria-label={text.filePost(name)}
          aria-describedby={
            [where && id, date && `${id}-date`].filter(Boolean).join(" ") ||
            undefined
          }
          data-tooltip={text.filePost(name)}
          aria-disabled={!online}
          onClick={(event) => {
            if (!online) return;
            viewer?.backOwner?.close();
            open(event.currentTarget);
          }}
        >
          <ResultIcon name="jump" />
        </button>
      )}
      {viewer && (
        <ChannelFilePreview
          previewContext={where}
          row={previewRow}
          list={list}
          file={row}
          language={language}
          read={(signal) => readFile(row.channelId ?? null, row.id, signal)}
        />
      )}
    </li>
  );
}
