import { memo, type ReactNode, useContext } from "react";
import { isMattermostId } from "../mattermost/model-fields.ts";
import { canonicalServerUrl } from "../mattermost/server-url.ts";
import {
  PublishedLinkNavigation,
  PublishedPostLink,
} from "./PublishedPostLink.tsx";
import "./message-metadata-link.css";

export const PostTimestamp = memo(function PostTimestamp({
  dateTime,
  label,
  description,
  continuation,
  postId,
  prepareOrigin,
  children,
}: {
  dateTime: string;
  label: string;
  description?: string;
  continuation?: boolean;
  postId?: string;
  prepareOrigin?: () => HTMLAnchorElement | null;
  children?: ReactNode;
}) {
  const navigation = useContext(PublishedLinkNavigation);
  const target =
    navigation && isMattermostId(postId)
      ? {
          kind: "web" as const,
          href: `${canonicalServerUrl(navigation.serverUrl)}/_redirect/pl/${postId}`,
        }
      : null;
  return (
    <time
      className={continuation ? "timeline-continuation-time" : undefined}
      onFocus={
        continuation
          ? (event) =>
              event.currentTarget.setAttribute("data-timestamp-focused", "")
          : undefined
      }
      onBlur={
        continuation
          ? (event) =>
              event.currentTarget.removeAttribute("data-timestamp-focused")
          : undefined
      }
      dateTime={dateTime}
      aria-description={description}
      data-tooltip={description}
    >
      <PublishedPostLink
        target={target}
        label={label}
        className="message-metadata-link"
        description={description}
        prepareOrigin={prepareOrigin}
      >
        {label}
      </PublishedPostLink>
      {children}
    </time>
  );
});
