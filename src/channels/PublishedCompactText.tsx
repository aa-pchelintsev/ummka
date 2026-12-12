import { Fragment, type ReactNode } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { PublishedHashtag } from "./PublishedHashtag.tsx";
import {
  PublishedInlineEmoji,
  PublishedTextEmoticon,
} from "./PublishedInlineEmoji.tsx";
import { PublishedMention, PublishedMentionText } from "./PublishedMention.tsx";
import { PublishedPostLink } from "./PublishedPostLink.tsx";
import { publishedInlineText } from "./published-post-document.ts";
import {
  type CompactPostText,
  compactTextRange,
} from "./published-post-excerpt.ts";
import "./published-compact-text.css";

const tags = {
  code: "code",
  emphasis: "em",
  strong: "strong",
  strike: "del",
} as const;

export function PublishedCompactText({
  content,
  resolveMentions = true,
  interactive,
  hashtagLinks = Boolean(interactive),
  start = 0,
  end = content.text.length,
}: {
  content: CompactPostText;
  resolveMentions?: boolean;
  interactive?: EntryLanguage;
  hashtagLinks?: boolean;
  start?: number;
  end?: number;
}) {
  const nodes: ReactNode[] = [];
  let link: CompactPostText["runs"][number]["link"];
  let children: ReactNode[] = [];
  function finishLink() {
    if (link)
      nodes.push(
        <PublishedPostLink
          key={`link-${nodes.length}`}
          target={link.target}
          label={publishedInlineText(link.children)}
          showAddress={link.showAddress}
        >
          {children}
        </PublishedPostLink>,
      );
    children = [];
  }
  for (const run of compactTextRange(content, start, end)) {
    if (interactive && run.link !== link) {
      finishLink();
      link = run.link;
    }
    let child: ReactNode = run.text;
    if (run.token?.kind === "emoji") {
      child = (
        <span className="published-compact-emoji">
          {run.token.emoticon ? (
            <PublishedTextEmoticon
              name={run.token.name}
              literal={run.token.text}
              quoteSource={run.token.quoteSource}
            />
          ) : (
            <PublishedInlineEmoji
              name={run.token.name}
              literal={run.token.text}
            />
          )}
        </span>
      );
    } else if (hashtagLinks && run.token?.kind === "hashtag") {
      child = (
        <PublishedHashtag
          tag={run.token.text}
          text={run.text}
          mail={interactive ? run.token.mail : undefined}
        />
      );
    } else if (resolveMentions && run.token?.kind === "mention") {
      child = interactive ? (
        <PublishedMention node={run.token} locale={interactive} />
      ) : (
        <PublishedMentionText node={run.token} />
      );
    }
    for (let style = run.styles.length - 1; style >= 0; style--) {
      const Tag = tags[run.styles[style]];
      child =
        Tag === "code" ? (
          <code className="published-compact-code">{child}</code>
        ) : (
          <Tag>{child}</Tag>
        );
    }
    (link ? children : nodes).push(
      <Fragment key={run.start}>{child}</Fragment>,
    );
  }
  finishLink();
  return nodes;
}
