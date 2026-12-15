import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { RenderPostEmoticons } from "./PublishedInlineEmoji.tsx";
import { PublishedMentionChannel } from "./PublishedMention.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { publishedPostDocument } from "./published-post-document.ts";
import {
  type CompactPostText,
  compactPostText,
} from "./published-post-excerpt.ts";
import "./channel-field-text.css";

export function useCompactChannelField(source?: string) {
  return useMemo(() => {
    if (!source?.trim()) return undefined;
    const content = compactPostText(
      publishedPostDocument({ message: source }),
      {
        textEmoticons: false,
      },
    );
    return content.text ? content : undefined;
  }, [source]);
}

function spokenText(node: Node): string {
  if (node instanceof HTMLImageElement)
    return node.alt.replace(/^:(.*):$/u, "$1");
  if (node instanceof Text) return node.data;
  return Array.from(node.childNodes, spokenText).join("");
}

export function useChannelFieldLabel(content?: CompactPostText) {
  const ref = useRef<HTMLElement>(null);
  const [rendered, setRendered] = useState<{
    content: CompactPostText;
    label: string;
  }>();
  useLayoutEffect(() => {
    const target = ref.current;
    if (
      !target ||
      !content?.runs.some(
        ({ token }) => token?.kind === "emoji" || token?.kind === "mention",
      )
    )
      return;
    const read = () =>
      setRendered({ content, label: spokenText(target) || content.text });
    read();
    const observer = new MutationObserver(read);
    observer.observe(target, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [content]);
  return {
    ref,
    label: rendered?.content === content ? rendered?.label : content?.text,
  };
}

export function ChannelFieldText({
  source,
  locale,
  channel,
  channelId,
  inDialog,
}: {
  source: string;
  locale: EntryLanguage;
  channel: string;
  channelId?: string;
  // A modal keeps its scrollable blocks inside its own reading surface.
  inDialog?: boolean;
}) {
  return (
    <div className="channel-field-text">
      <PublishedMentionChannel channelId={channelId}>
        <RenderPostEmoticons value={false}>
          <PublishedPostBody
            documentSpacing
            message={source}
            locale={locale}
            authorName={channel}
            inlineBlocks={inDialog}
          />
        </RenderPostEmoticons>
      </PublishedMentionChannel>
    </div>
  );
}
