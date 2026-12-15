import {
  createContext,
  type ReactNode,
  type Ref,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { isMobile } from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import { imageDisclosure } from "../mattermost/image-disclosure.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { AttachmentWindow } from "./PublishedAttachments.tsx";
import { canShowPicture, cardFiles } from "./post-attachment-cards.ts";

export const MediaPreferences = createContext({
  scope: "",
  collapsed: false,
  linkPreviews: true,
});
export function PostImageDisclosure({
  postId,
  place,
  label,
  language,
  addressed,
  eligible = true,
  retain = false,
  inline = false,
  toggleRef,
  pending = false,
  children,
}: {
  postId: string;
  place: string;
  label: string;
  language: EntryLanguage;
  addressed?: boolean;
  eligible?: boolean;
  retain?: boolean;
  inline?: boolean;
  toggleRef?: Ref<HTMLButtonElement>;
  pending?: boolean;
  children: ReactNode;
}) {
  const { scope, collapsed } = useContext(MediaPreferences);
  const preference = useMemo(
    () => imageDisclosure(scope, postId, place, collapsed),
    [scope, postId, place, collapsed],
  );
  const preferred = useSyncExternalStore(
    preference.subscribe,
    preference.read,
    () => true,
  );
  const expanded = pending || preferred;
  const visible = !eligible || expanded || isMobile || !scope;
  const [wasVisible, setWasVisible] = useState(visible && retain);
  useLayoutEffect(() => {
    if (retain && visible) setWasVisible(true);
  }, [retain, visible]);
  if (isMobile || !scope) return children;
  const action =
    language === "ru"
      ? expanded
        ? "Свернуть"
        : "Развернуть"
      : expanded
        ? "Collapse"
        : "Expand";
  const Wrapper = inline ? "span" : "div";
  return (
    <Wrapper
      className={eligible ? "post-image-disclosure" : undefined}
      style={eligible ? undefined : { display: "contents" }}
    >
      {eligible && (
        <button
          type="button"
          ref={toggleRef}
          disabled={pending}
          style={pending ? { visibility: "hidden" } : undefined}
          className="post-image-toggle"
          aria-label={action + " " + label}
          title={action + " " + label}
          data-navigation-file={(!expanded && addressed) || undefined}
          aria-expanded={expanded}
          onClick={() => preference.toggle(!expanded)}
        >
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d={expanded ? "m4 6 4 4 4-4" : "m6 4 4 4-4 4"} />
          </svg>
          {!expanded && label}
        </button>
      )}
      {retain ? (
        <div
          hidden={!visible}
          style={visible ? { display: "contents" } : undefined}
        >
          {(visible || wasVisible) && children}
        </div>
      ) : (
        visible && children
      )}
    </Wrapper>
  );
}

export function MessageFilesDisclosure({
  post,
  language,
  children,
}: {
  post: LocalPost;
  language: EntryLanguage;
  children: ReactNode;
}) {
  const window = useContext(AttachmentWindow);
  const files = post.attachments ? cardFiles(post.attachments) : [];
  const item = files[0];
  if (
    files.length !== 1 ||
    !item ||
    !window ||
    !canShowPicture(item, window.connection)
  )
    return children;
  return (
    <PostImageDisclosure
      postId={post.id}
      language={language}
      place="files"
      addressed={window?.resultFile === item.id}
      label={item.name || (language === "ru" ? "Изображение" : "Image")}
    >
      {children}
    </PostImageDisclosure>
  );
}
