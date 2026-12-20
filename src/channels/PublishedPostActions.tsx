import {
  type ContextType,
  type PointerEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { isMobile } from "../build-platform.ts";
import { AnchoredMenuLabel } from "../controls/AnchoredMenuLabel.tsx";
import { observeAnchoredMenu } from "../controls/anchored-menu.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { LinkIcon } from "../controls/LinkIcon.tsx";
import { prefersActionSheet, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { draftCopy } from "./draft-copy.ts";
import {
  ownPublishedPostCopy,
  postEditLimitLabel,
} from "./own-published-post-copy.ts";
import { CollectionMark } from "./PostCollectionPane.tsx";
import { PostTimestamp } from "./PostTimestamp.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import {
  PostReactionPeopleAction,
  PostReactionToolbar,
} from "./PublishedPostReactions.tsx";
import { PostActionScope, type QuoteDraft } from "./post-action-scope.ts";
import { attachmentExcerpt } from "./post-attachment-cards.ts";
import { publishedPostPreview } from "./published-post-summary.ts";
import { quoteMarkdown } from "./quote-selection.ts";
import { ReplyIcon } from "./ReplyIcon.tsx";
import {
  OwnPublishedPost,
  type PostSurface,
} from "./use-own-published-post.ts";
import { PublishedReactions } from "./use-published-reactions.ts";

type Scope = NonNullable<ContextType<typeof PostActionScope>>;
type PostTime = { label: string; dateTime: string; dayLabel: string };
type PublishedActions = {
  post: LocalPost;
  reactionPost?: LocalPost;
  author: string;
  knownAuthor?: string;
  avatar: ReactNode;
  language: EntryLanguage;
  surface?: PostSurface;
  openThread?: () => void;
  quoteDraft?: QuoteDraft;
  postTime?: PostTime;
  editedLabel?: string;
};

export function PublishedPostActions({
  canQuote,
  ...props
}: Omit<PublishedActions, "quoteDraft"> & { canQuote: boolean }) {
  const scope = useContext(PostActionScope);
  if (!scope) return null;
  const { post, surface = "channel" } = props;
  const target = scope.quoteDrafts?.[surface];
  const quoteDraft =
    canQuote &&
    target?.channelId === post.channelId &&
    (surface !== "thread" || target.rootId === (post.rootId || post.id))
      ? target
      : undefined;
  return <PostActions {...props} scope={scope} quoteDraft={quoteDraft} />;
}

function PostActions({
  post,
  reactionPost = post,
  author,
  knownAuthor,
  avatar,
  language,
  surface = "channel",
  openThread,
  quoteDraft,
  postTime,
  editedLabel,
  scope,
}: PublishedActions & { scope: Scope }) {
  const id = useId();
  const reaction = useContext(PublishedReactions)?.overlay;
  const ownsPalette = reaction?.kind === "palette" && reaction.anchor.id === id;
  const status = useSyncExternalStore(
    scope.account.subscribeToSavedPostState,
    () => scope.account.getSavedPostPresentation(post.id),
  );
  const { text, online, open, save } = scope;
  const bookmark = useMemo(
    () => savePresentation(status, { text, online }),
    [status, text, online],
  );
  const thread = post.type === "burn_on_read" ? undefined : openThread;
  const anchor = scope.anchor?.id === id ? scope.anchor : null;
  const expanded = Boolean(anchor);
  const postId = post.id;
  const label = postTime
    ? `${text.actions} · ${author}, ${postTime.label}`
    : text.actions;
  const saveButton = useMemo(
    () =>
      !isMobile && (
        <SaveButton
          bookmark={bookmark}
          onChange={(origin) => {
            origin.focus({ preventScroll: true });
            save(postId, !bookmark.filled, origin);
          }}
        />
      ),
    [bookmark, save, postId],
  );
  const menuButton = useMemo(
    () => (
      <button
        type="button"
        id={id}
        className="timeline-post-actions"
        aria-haspopup="dialog"
        aria-controls={expanded ? `${id}-menu` : undefined}
        aria-expanded={expanded}
        data-post-tools-open={expanded || ownsPalette || undefined}
        aria-label={label}
        data-tooltip={text.actions}
        onKeyDown={guardButtonActivation}
        onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true });
          open(
            e.currentTarget,
            e.detail > 0 ? { x: e.clientX, y: e.clientY } : undefined,
          );
        }}
      >
        <svg
          aria-hidden="true"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="currentColor"
        >
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
    ),
    [id, expanded, ownsPalette, label, text.actions, open],
  );
  return (
    <>
      <PostReactionToolbar post={reactionPost} surface={surface} />
      {saveButton}
      {menuButton}
      {anchor &&
        createPortal(
          <ActionDialog
            anchor={anchor}
            author={author}
            knownAuthor={knownAuthor}
            avatar={avatar}
            post={post}
            reactionPost={reactionPost}
            language={language}
            surface={surface}
            scope={scope}
            openThread={thread}
            quoteDraft={quoteDraft}
            bookmark={bookmark}
            postTime={postTime}
            editedLabel={editedLabel}
          />,
          document.body,
        )}
    </>
  );
}

function savePresentation(
  status: ReturnType<Scope["account"]["getSavedPostPresentation"]>,
  { text, online }: Pick<Scope, "text" | "online">,
) {
  const filled = status === "saved" || status === "removing";
  const busy = status === "saving" || status === "removing";
  let detail: string | undefined;
  if (status === "unconfirmed") detail = text.savedUnconfirmed;
  else if (!filled && !busy && status !== "unsaved") {
    detail = !online
      ? text.savedOffline
      : status === "read-refused"
        ? text.savedReadRefused
        : status === "read-failed"
          ? text.savedReadFailed
          : text.savedLoading;
  }
  const label =
    status === "saving"
      ? text.saving
      : status === "removing"
        ? text.removing
        : filled
          ? text.unsave
          : text.save;
  return { busy, detail, filled, label };
}

function SaveButton({
  bookmark,
  onChange,
  menu = false,
  control,
}: {
  bookmark: ReturnType<typeof savePresentation>;
  onChange: (origin: HTMLButtonElement) => void;
  menu?: boolean;
  control?: Ref<HTMLButtonElement>;
}) {
  const hint = useId();
  const { busy, detail, filled, label } = bookmark;
  const disabled = busy || Boolean(detail);
  return (
    <button
      ref={control}
      type="button"
      className={menu ? "post-actions-save" : "timeline-post-save"}
      aria-label={label}
      aria-busy={busy || undefined}
      aria-disabled={disabled || undefined}
      aria-describedby={menu && detail ? hint : undefined}
      aria-description={menu ? undefined : detail}
      data-tooltip={menu ? undefined : (detail ?? label)}
      onKeyDown={(event) => guardButtonActivation(event, disabled)}
      onClick={(event) => {
        if (!disabled) onChange(event.currentTarget);
      }}
    >
      <CollectionMark kind="all" filled={filled} />
      {menu && (
        <span>
          <strong>{label}</strong>
          {detail && <small id={hint}>{detail}</small>}
        </span>
      )}
    </button>
  );
}

function continuePostMenuHover(
  row: HTMLElement | null,
  pointer: Scope["pointer"],
) {
  if (
    !row ||
    !pointer ||
    document.documentElement.hasAttribute("data-keyboard-navigation") ||
    !window.matchMedia("(hover: hover) and (pointer: fine)").matches
  )
    return;
  // WebKit can hit-test the exposed row before it updates :hover on pointer movement.
  if (!row.contains(document.elementFromPoint(pointer.x, pointer.y))) return;
  row.setAttribute("data-post-pointer-return", "");
  const hold = new AbortController();
  const clear = () => {
    row.removeAttribute("data-post-pointer-return");
    hold.abort();
  };
  const untilInput = { capture: true, passive: true, signal: hold.signal };
  for (const type of [
    "pointermove",
    "pointerdown",
    "scroll",
    "resize",
    "keydown",
  ])
    window.addEventListener(type, clear, untilInput);
  window.addEventListener("blur", clear, { signal: hold.signal });
  document.documentElement.addEventListener("pointerleave", clear, {
    signal: hold.signal,
  });
}

function ActionDialog({
  anchor,
  author,
  knownAuthor,
  avatar,
  post,
  reactionPost,
  language,
  surface,
  scope,
  openThread,
  quoteDraft,
  bookmark,
  postTime,
  editedLabel,
}: {
  anchor: HTMLButtonElement;
  author: string;
  knownAuthor?: string;
  avatar: ReactNode;
  post: LocalPost;
  reactionPost: LocalPost;
  language: EntryLanguage;
  surface: PostSurface;
  scope: Scope;
  openThread?: () => void;
  quoteDraft?: QuoteDraft;
  bookmark: ReturnType<typeof savePresentation>;
  postTime?: PostTime;
  editedLabel?: string;
}) {
  const own = useContext(OwnPublishedPost);
  const rights = own?.controls(post);
  const ownText = ownPublishedPostCopy[language];
  const held = own?.verifications.has(post.id);
  function ownAction(kind: "edit" | "delete" | "history") {
    if (!own || dismissed.current || !scope.isCurrent(anchor)) return;
    const scrollTop = actionList.current?.scrollTop ?? 0;
    dismiss();
    own.start(kind, {
      post,
      origin: anchor,
      surface,
      subjectAuthor: knownAuthor,
      reopenMenu:
        kind === "delete" && rights && !rights.own
          ? (button) => {
              if (!scope.isCurrent(button)) return false;
              scope.open(button, undefined, scrollTop);
              return true;
            }
          : undefined,
    });
  }
  const dialog = useRef<HTMLDialogElement>(null);
  const actionList = useRef<HTMLDivElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const deleteAction = useRef<HTMLButtonElement>(null);
  const saveAction = useRef<HTMLButtonElement>(null);
  const waitingForBookmark = useRef(Boolean(bookmark.detail));
  const [bookmarkAnnouncement, setBookmarkAnnouncement] = useState("");
  const dismissed = useRef(false);
  const pointer = useRef(scope.pointer);
  const copying = useRef(false);
  const title = useId();
  const { message, cards, attachments } = post;
  const showExcerpt = Boolean(postTime);
  const preview = useMemo(
    () => (showExcerpt ? publishedPostPreview({ message, cards }) : undefined),
    [cards, message, showExcerpt],
  );
  const excerpt =
    showExcerpt && !preview
      ? attachmentExcerpt(attachments, language)
      : preview?.text;
  const { close, deleteScrollTop, ownsRoute, text } = scope;
  const dismiss = useCallback(() => {
    dismissed.current = true;
    close(anchor);
  }, [anchor, close]);
  const stamp = postTime ? `${postTime.dayLabel}, ${postTime.label}` : "";
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const row = anchor.closest<HTMLElement>("article");
    dismissed.current = false;
    modal.showModal();
    const stopPositioning = observeAnchoredMenu(
      modal,
      () => ({ element: anchor, align: "right" }),
      {
        actionSheet: prefersActionSheet,
        onCompactChange(compact, focused) {
          if (
            focused?.matches(
              ".post-actions-byline__timestamp a, .post-actions-compact-timestamp a",
            )
          ) {
            modal
              .querySelector<HTMLAnchorElement>(
                compact
                  ? ".post-actions-compact-timestamp a"
                  : ".post-actions-byline__timestamp a",
              )
              ?.focus();
          }
        },
      },
    );
    const list = actionList.current;
    const remove = deleteAction.current;
    if (deleteScrollTop !== undefined && list && remove) {
      list.scrollTop = deleteScrollTop;
      remove.focus({ preventScroll: true });
      const bounds = list.getBoundingClientRect();
      const target = remove.getBoundingClientRect();
      if (target.bottom > bounds.bottom || target.top < bounds.top)
        remove.scrollIntoView({ block: "nearest" });
    } else {
      (action.current ?? saveAction.current)?.focus({ preventScroll: true });
    }
    return () => {
      const wasDismissed = dismissed.current;
      dismissed.current = true;
      stopPositioning();
      const ownedFocus =
        modal.contains(document.activeElement) ||
        document.activeElement === document.body;
      modal.close();
      queueMicrotask(() => {
        if (!ownsRoute()) return;
        if (wasDismissed) continuePostMenuHover(row, pointer.current);
        if (
          !ownedFocus ||
          (document.activeElement !== document.body &&
            document.activeElement !== anchor)
        )
          return;
        if (anchor.isConnected) anchor.focus({ preventScroll: true });
        else if (row?.isConnected) {
          row.tabIndex = -1;
          row.focus({ preventScroll: true });
        }
      });
    };
  }, [anchor, deleteScrollTop, ownsRoute]);
  useLayoutEffect(() => {
    if (
      !scope.allowed &&
      (document.activeElement === document.body ||
        document.activeElement === dialog.current)
    )
      (action.current ?? saveAction.current)?.focus({ preventScroll: true });
  }, [scope.allowed]);
  useLayoutEffect(() => {
    if (
      waitingForBookmark.current &&
      !bookmark.detail &&
      !bookmark.busy &&
      document.activeElement === saveAction.current
    )
      setBookmarkAnnouncement(bookmark.label);
    waitingForBookmark.current = Boolean(bookmark.detail);
  }, [bookmark.detail, bookmark.busy, bookmark.label]);
  useLayoutEffect(() => {
    const button = saveAction.current;
    if (!bookmark.detail || !button) return;
    const rememberHeight = () => {
      const height = button.getBoundingClientRect().height;
      if (height > (Number.parseFloat(button.style.minBlockSize) || 0))
        button.style.minBlockSize = `${height}px`;
    };
    rememberHeight();
    const size = new ResizeObserver(rememberHeight);
    size.observe(button);
    return () => size.disconnect();
  }, [bookmark.detail]);
  useEffect(
    () => () => {
      if (!anchor.isConnected) close(anchor);
    },
    [anchor, close],
  );
  function rememberPointer(event: PointerEvent<HTMLDialogElement>) {
    pointer.current =
      event.pointerType === "mouse"
        ? { x: event.clientX, y: event.clientY }
        : undefined;
  }
  async function copy() {
    if (copying.current) return;
    copying.current = true;
    const isCurrent = scope.copyGuard(anchor);
    let message: string;
    // Begin the clipboard operation in the initiating gesture on desktop WebKit.
    try {
      const copied = await scope.copyLink(
        post.id,
        () => !dismissed.current && isCurrent(),
      );
      if (!copied) return;
      message = text.copied;
    } catch {
      message = text.failed;
    } finally {
      copying.current = false;
    }
    if (dismissed.current || !isCurrent()) return;
    dismiss();
    scope.notify(
      anchor,
      message,
      message === text.copied ? "success" : "error",
    );
  }
  const timestamp = postTime && (
    <PostTimestamp
      dateTime={postTime.dateTime}
      label={stamp}
      postId={post.id}
      prepareOrigin={() => {
        // Keep the link in the timeline as the source after the menu closes.
        const origin = anchor
          .closest(".timeline-post")
          ?.querySelector<HTMLAnchorElement>("time > a.message-metadata-link");
        if (origin) dismiss();
        return origin ?? null;
      }}
    />
  );
  return (
    <WindowDialog
      presentation="actions"
      ref={dialog}
      id={`${anchor.id}-menu`}
      className="post-actions-dialog modal-layout anchored-menu"
      aria-labelledby={title}
      onKeyDown={guardButtonActivation}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onPointerMove={rememberPointer}
      onPointerDown={rememberPointer}
    >
      <header className="post-actions-heading anchored-menu__heading">
        <span
          aria-hidden="true"
          className="timeline-avatar post-actions-avatar anchored-menu__mark"
        >
          {avatar}
        </span>
        <div className="anchored-menu__title">
          <AnchoredMenuLabel id={title} text={text.actions} />
          <div className="post-actions-byline">
            <AnchoredMenuLabel as="small" text={author} />
            {timestamp && (
              <span className="post-actions-byline__timestamp">
                {" · "}
                {timestamp}
                {editedLabel && ` · ${editedLabel}`}
              </span>
            )}
          </div>
          {excerpt && (
            <p
              className="post-actions-excerpt anchored-menu__preview"
              dir="auto"
            >
              {preview ? (
                <PublishedCompactText
                  content={preview}
                  resolveMentions={false}
                />
              ) : (
                excerpt
              )}
            </p>
          )}
        </div>
        <button type="button" aria-label={text.close} onClick={dismiss}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="m4 4 8 8 M12 4l-8 8" />
          </svg>
        </button>
      </header>
      <div ref={actionList} className="modal-scroll anchored-menu__actions">
        {timestamp && (
          <div className="post-actions-compact-timestamp">
            {timestamp}
            {editedLabel && <small>{editedLabel}</small>}
          </div>
        )}
        <PostReactionToolbar
          post={reactionPost}
          surface={surface}
          menuAnchor={anchor}
          dismiss={dismiss}
        />
        <div className="post-actions-options">
          <PostReactionPeopleAction
            post={reactionPost}
            surface={surface}
            anchor={anchor}
            dismiss={dismiss}
          />
          {openThread && (
            <button
              type="button"
              ref={action}
              onClick={() => {
                if (dismissed.current || !scope.isCurrent(anchor)) return;
                dismiss();
                openThread();
              }}
            >
              <svg
                aria-hidden="true"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 14l-3-3h-7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v10M14 15v2a1 1 0 0 1-1 1H6l-3 3V11a1 1 0 0 1 1-1h2" />
              </svg>
              {scope.canReply ? text.reply : text.openThread}
            </button>
          )}
          {quoteDraft && (
            <button
              type="button"
              ref={openThread ? undefined : action}
              onClick={() => {
                if (dismissed.current || !scope.isCurrent(anchor)) return;
                flushSync(dismiss);
                quoteDraft.insert(quoteMarkdown(post.message));
              }}
            >
              <ReplyIcon size={18} />
              {draftCopy[language].quoteReply}
            </button>
          )}
          <SaveButton
            bookmark={bookmark}
            control={saveAction}
            menu
            onChange={() => {
              if (!dismissed.current)
                scope.save(post.id, !bookmark.filled, anchor, dismiss);
            }}
          />
          {scope.allowed && (
            <button type="button" onClick={() => void copy()}>
              <LinkIcon size={18} />
              {text.copy}
            </button>
          )}
          {scope.personalUnread?.surface === surface &&
            scope.personalUnread.channelId === post.channelId && (
              <button
                type="button"
                aria-disabled={scope.personalUnread.busy || undefined}
                aria-busy={scope.personalUnread.busy || undefined}
                onClick={() => {
                  if (
                    dismissed.current ||
                    !scope.isCurrent(anchor) ||
                    !scope.personalUnread ||
                    scope.personalUnread.busy
                  )
                    return;
                  dismiss();
                  scope.personalUnread.mark(post);
                }}
              >
                <svg
                  aria-hidden="true"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M10.585 10.587a2 2 0 0 0 2.829 2.828M16.681 16.673A8.717 8.717 0 0 1 12 18c-3.6 0-6.6-2-9-6 1.272-2.12 2.712-3.678 4.32-4.674m2.86-1.146A9.055 9.055 0 0 1 12 6c3.6 0 6.6 2 9 6-.666 1.11-1.379 2.067-2.138 2.87M3 3l18 18" />
                </svg>
                {text.markUnread}
              </button>
            )}
          {rights && rights.edit !== "unknown" && (
            <OwnMenuAction
              kind="edit"
              label={ownText.edit}
              detail={
                held
                  ? ownText.incomplete
                  : rights.edit === "expired" && own?.seconds
                    ? postEditLimitLabel(language, own.seconds)
                    : undefined
              }
              activate={() => ownAction("edit")}
            />
          )}
          {rights?.remove && (
            <OwnMenuAction
              ref={deleteAction}
              kind="delete"
              label={ownText.remove}
              detail={held ? ownText.incomplete : undefined}
              activate={() => ownAction("delete")}
            />
          )}
          {rights?.history && !held && (
            <OwnMenuAction
              kind="history"
              label={ownText.history}
              activate={() => ownAction("history")}
            />
          )}
        </div>
      </div>
      <span className="post-action-announcement" role="status">
        {bookmarkAnnouncement}
      </span>
    </WindowDialog>
  );
}

const ownMenuIcons = {
  edit: "M4 16v4h4L20 8l-4-4L4 16zm10-10 4 4",
  delete: "M4 7h16m-14 0 1 13h10l1-13M9 7V4h6v3m-5 3v7m4-7v7",
  history: "M4 12a8 8 0 1 0 2-5m-2-3v5h5m3-2v5l3 2",
};

function OwnMenuAction({
  ref,
  kind,
  label,
  detail,
  activate,
}: {
  ref?: Ref<HTMLButtonElement>;
  kind: keyof typeof ownMenuIcons;
  label: string;
  detail?: string;
  activate: () => void;
}) {
  const hint = useId();
  return (
    <button
      ref={ref}
      type="button"
      aria-disabled={Boolean(detail) || undefined}
      aria-describedby={detail ? hint : undefined}
      className={kind === "delete" ? "post-actions-destructive" : undefined}
      onKeyDown={(event) => guardButtonActivation(event, Boolean(detail))}
      onClick={() => {
        if (!detail) activate();
      }}
    >
      <svg
        aria-hidden="true"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={ownMenuIcons[kind]} />
      </svg>
      <span>
        {label}
        {detail && <small id={hint}>{detail}</small>}
      </span>
    </button>
  );
}
