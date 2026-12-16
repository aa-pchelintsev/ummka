import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import { CollectionHeader } from "./CollectionHeader.tsx";
import { CollectionPageBoundary } from "./CollectionPageBoundary.tsx";
import {
  CollectionReadNotice,
  useCollectionRefreshVisibility,
} from "./CollectionReadNotice.tsx";
import {
  type CollectionReading,
  CollectionScroll,
  useCollectionReading,
} from "./CollectionScroll.tsx";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import { collectionCopy } from "./collection-copy.ts";
import { useAccountTimeZone } from "./display-preferences.ts";
import { MessageAuthorAvatar } from "./MessageAuthorAvatar.tsx";
import type { openMentionList } from "./mention-list.ts";
import { PageEdge } from "./PageEdge.tsx";
import { PanelState } from "./PanelState.tsx";
import { PostExcerptAction } from "./PostExcerptAction.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { publishedPostPreview } from "./published-post-summary.ts";
import "./collection-result.css";
import "./mentions.css";

type Model = ReturnType<typeof openMentionList>;
type Snapshot = ReturnType<Model["getSnapshot"]>;
export const mentionCopy = {
  en: {
    title: "Mentions",
    back: "Back to mentions",
    empty: "No mentions yet",
    detail: "Mentions of you and the whole channel will appear here.",
    more: "Load earlier mentions",
    close: "Close panel",
  },
  ru: {
    title: "Упоминания",
    back: "К упоминаниям",
    empty: "Упоминаний пока нет",
    detail: "Здесь появятся обращения к вам и ко всему каналу.",
    more: "Загрузить более ранние упоминания",
    close: "Закрыть панель",
  },
};

export function MentionMark() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-5.5 8.28" />
    </svg>
  );
}

const MentionExcerpt = memo(function MentionExcerpt({
  message,
  cards,
}: {
  message?: string;
  cards?: readonly IntegrationCard[];
}) {
  const body = publishedPostPreview({ message, cards });
  return (
    <small>
      {body && <PublishedCompactText content={body} hashtagLinks />}
    </small>
  );
});

export function MentionsPane({
  compact,
  tabs,
  activityTitle,
  state,
  model,
  language,
  team,
  online,
  standalone,
  authorName,
  authorProfile,
  channelName,
  openRow,
  restore,
  reading,
  close,
}: {
  compact: boolean;
  tabs?: ReactNode;
  activityTitle?: string;
  state: Snapshot;
  model: Model;
  language: EntryLanguage;
  team: string;
  online: boolean;
  standalone: boolean;
  authorName: (id: string) => string | undefined;
  authorProfile?: (id: string) => ProfileAvatarIdentity | undefined;
  channelName: (id: string) => string | undefined;
  openRow: (id: string, trigger: HTMLButtonElement, scroll: number) => void;
  restore: { id: string; scroll: number } | null;
  reading?: CollectionReading;
  close: () => void;
}) {
  const showRefresh = useCollectionRefreshVisibility(
    state.status === "refreshing",
  );
  const text = mentionCopy[language],
    common = collectionCopy[language];
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const emptyTitle = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLElement>(null);
  const edge = useRef<HTMLButtonElement>(null);
  const focusedPage = useRef<number | null>(null);
  const readNext = useCallback(() => {
    if (edge.current && document.activeElement === edge.current)
      focusedPage.current = state.items.length;
    void model.load();
  }, [model, state.items.length]);
  useLayoutEffect(() => {
    const index = focusedPage.current;
    if (index === null || state.edge === "loading") return;
    focusedPage.current = null;
    if (
      document.activeElement !== document.body &&
      document.activeElement !== edge.current
    )
      return;
    const fresh = state.items[index];
    const row =
      fresh &&
      list.current?.querySelector<HTMLButtonElement>(
        `[data-collection-post="${CSS.escape(fresh.id)}"]`,
      );
    (row ?? edge.current ?? heading.current)?.focus({ preventScroll: true });
  }, [state]);
  const initial = useRef(restore);
  useCollectionReading(list, heading, initial, reading);
  useEffect(() => {
    if (
      !online ||
      state.manualPage ||
      state.status !== "ready" ||
      state.edge !== "idle" ||
      state.nextPage === null ||
      !edge.current
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries.some(
            (entry) => entry.isIntersecting && entry.intersectionRatio > 0,
          )
        )
          readNext();
      },
      { root: list.current },
    );
    observer.observe(edge.current);
    return () => observer.disconnect();
  }, [
    online,
    readNext,
    state.status,
    state.nextPage,
    state.edge,
    state.manualPage,
  ]);
  const timeZone = useAccountTimeZone();
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(language, {
        day: "numeric",
        month: "long",
        timeZone,
      }),
    [language, timeZone],
  );
  const canPage = online && state.nextPage !== null && state.status === "ready";
  const edgeFailed = state.edge === "network" || state.edge === "storage";
  return (
    <aside
      className="mentions-pane"
      data-standalone={standalone || undefined}
      aria-labelledby={id}
    >
      <CollectionHeader
        compact={compact}
        icon={tabs ? null : <MentionMark />}
        caption={team}
        closeLabel={text.close}
        close={close}
      >
        <h2 ref={heading} tabIndex={-1} id={id}>
          {activityTitle ?? text.title}
        </h2>
      </CollectionHeader>
      {tabs}
      <CollectionScroll
        pane={list}
        label={collectionCopy[language].content}
        preserveLeading
        keepTop={Boolean(state.newer)}
      >
        <CollectionReadNotice
          kind="mentions"
          status={state.status}
          showRefresh={showRefresh}
          hasResponse={state.hasResponse}
          online={online}
          language={language}
          list={list}
          heading={heading}
          refresh={() => void model.retry(reading?.anchor())}
        />
        <CollectionPageBoundary
          kind="mentions"
          direction="newer"
          status={state.newer}
          usable={
            online && state.status === "ready" && state.edge !== "loading"
          }
          language={language}
          list={list}
          heading={heading}
          load={() => void model.loadNewer()}
        />
        {state.items.map((post) => {
          const author = post.userId ? authorName(post.userId) : undefined;
          const name = author ?? common.member;
          return (
            <PostExcerptAction
              key={post.id}
              postId={post.id}
              className="collection-result mention-result"
              current={restore?.id === post.id}
              disabled={!online}
              open={(button) =>
                openRow(post.id, button, list.current?.scrollTop ?? 0)
              }
            >
              <MessageAuthorAvatar
                className="mention-avatar"
                post={post}
                profile={post.userId ? authorProfile?.(post.userId) : undefined}
                language={language}
              >
                <ProfileAvatar
                  profile={
                    post.userId ? authorProfile?.(post.userId) : undefined
                  }
                >
                  {author ? Array.from(author)[0] : "•"}
                </ProfileAvatar>
              </MessageAuthorAvatar>
              <span className="mention-result-copy">
                <strong className="collection-result__heading">
                  <CustomStatusName
                    person={
                      post.userId ? authorProfile?.(post.userId) : undefined
                    }
                    language={language}
                  >
                    {name}
                  </CustomStatusName>
                  {" · "}
                  {channelName(post.channelId) || common.conversation}
                  {post.rootId &&
                    ` · ${common.reply.toLocaleLowerCase(language)}`}
                </strong>
                <MentionExcerpt message={post.message} cards={post.cards} />
              </span>
              {post.createAt !== undefined && (
                <time
                  data-post-timestamp=""
                  dateTime={new Date(post.createAt).toISOString()}
                >
                  {date.format(post.createAt)}
                </time>
              )}
            </PostExcerptAction>
          );
        })}
        {state.hasResponse &&
          !state.items.length &&
          !state.newer &&
          state.nextPage === null && (
            <PanelState
              variant="empty"
              title={text.empty}
              titleRef={emptyTitle}
              message={text.detail}
            />
          )}
        {!online && state.hasResponse && (
          <PanelState variant="stale" role="status" message={common.offline} />
        )}
        <CollectionPageBoundary
          kind="mentions"
          direction="older"
          status={
            state.manualPage && state.nextPage !== null
              ? state.edge === "idle"
                ? "available"
                : state.edge
              : undefined
          }
          usable={
            online && state.status === "ready" && state.newer !== "loading"
          }
          language={language}
          list={list}
          heading={heading}
          load={() => void model.load()}
        />
        {state.firstInaccessiblePostTime > 0 && (
          <p role="status">{common.unavailableHistory}</p>
        )}
        {!state.manualPage &&
          (state.edge === "loading" || edgeFailed || canPage) && (
            <PageEdge
              surface="list"
              loading={state.edge === "loading"}
              failed={edgeFailed}
              description={
                edgeFailed
                  ? state.edge === "storage"
                    ? common.storage
                    : common.network
                  : state.edge === "loading"
                    ? common.next
                    : undefined
              }
            >
              {canPage && state.edge !== "loading" && (
                <button
                  ref={edge}
                  className="page-edge__action text-action"
                  type="button"
                  onClick={readNext}
                >
                  {edgeFailed ? common.retry : text.more}
                </button>
              )}
            </PageEdge>
          )}
      </CollectionScroll>
    </aside>
  );
}
