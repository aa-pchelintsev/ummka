import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { type EntryLanguage, formatList } from "../entry/language.ts";
import { CollectionHeader } from "./CollectionHeader.tsx";
import {
  CollectionReadNotice,
  usePostCollectionRefresh,
} from "./CollectionReadNotice.tsx";
import {
  type CollectionReading,
  CollectionScroll,
  collectionRowOffset,
  useCollectionPaging,
  useCollectionReading,
} from "./CollectionScroll.tsx";
import { collectionCopy } from "./collection-copy.ts";
import { mentionCopy } from "./MentionsPane.tsx";
import { PageEdge } from "./PageEdge.tsx";
import { PanelState } from "./PanelState.tsx";
import { PostSummary, useSummaryDates } from "./PostSummary.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import {
  PublishedPostReactions,
  ReactionIcon,
} from "./PublishedPostReactions.tsx";
import { cardFiles } from "./post-attachment-cards.ts";
import { firstGrapheme } from "./profile-initials.ts";
import {
  type openReactionList,
  type ReceivedPost,
  reactionAuthors,
  waitingForReactionRows,
} from "./reaction-list.ts";
import type { TimelineAuthor } from "./TimelinePost.tsx";
import { useFittingNames } from "./use-fitting-names.ts";
import { publishedReactionText } from "./use-published-reactions.ts";
import type { ActivityTab } from "./use-reaction-activity.ts";
import "./reactions-pane.css";

export const reactionCopy = {
  ru: {
    title: "Реакции",
    button: "Реакции на мои сообщения",
    both: "Упоминания и реакции",
    back: "К реакциям",
    fresh: "Есть новые реакции",
    members: "Участники",
    reply: "ответ",
    dm: "Личная беседа",
    files: "Вложений",
    load: "Загрузить ещё",
    empty: "Реакций пока нет",
    offline: "Без сети. Показаны реакции с этого устройства.",
    device: "На устройстве пока нет реакций",
    detail:
      "Здесь появятся реакции других участников на ваши сообщения и ответы.",
  },
  en: {
    title: "Reactions",
    button: "Reactions to my messages",
    both: "Mentions and reactions",
    back: "Back to reactions",
    fresh: "New reactions",
    members: "Members",
    reply: "reply",
    dm: "Direct message",
    files: "Attachments",
    load: "Load more",
    empty: "No reactions yet",
    offline: "Offline. Showing reactions saved on this device.",
    device: "No reactions on this device yet",
    detail:
      "Reactions from other members to your messages and replies will appear here.",
  },
};
export function ActivityTabs({
  prefix,
  selected,
  language,
  fresh,
  onSelect,
}: {
  prefix: string;
  selected: ActivityTab;
  language: EntryLanguage;
  fresh: boolean;
  onSelect: (tab: ActivityTab) => void;
}) {
  const text = reactionCopy[language];
  const tabs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = tabs.current;
    return () => {
      if (node?.contains(document.activeElement))
        node
          .closest(".mentions-pane")
          ?.querySelector<HTMLElement>("h2")
          ?.focus({ preventScroll: true });
    };
  }, []);
  function change(tab: ActivityTab) {
    if (tab === selected) return;
    onSelect(tab);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLButtonElement>(".activity-tabs [aria-selected=true]")
        ?.focus(),
    );
  }
  return (
    <div
      ref={tabs}
      role="tablist"
      aria-label={text.both}
      className="activity-tabs inbox-tabs panel-tabs"
    >
      {(["mentions", "reactions"] as const).map((tab) => (
        <button
          key={tab}
          type="button"
          className="panel-tabs__tab"
          role="tab"
          id={`${prefix}-${tab}`}
          aria-controls={`${prefix}-page`}
          aria-selected={selected === tab}
          tabIndex={selected === tab ? 0 : -1}
          onClick={() => change(tab)}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
              return;
            event.preventDefault();
            change(
              event.key === "Home"
                ? "mentions"
                : event.key === "End"
                  ? "reactions"
                  : tab === "mentions"
                    ? "reactions"
                    : "mentions",
            );
          }}
        >
          <span className="panel-tabs__label">
            {tab === "mentions" ? mentionCopy[language].title : text.title}
          </span>
          {tab === "reactions" && fresh && (
            <span className="reaction-new">
              <span className="collection-announcement">{text.fresh}</span>
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

function ReactionAuthors({
  post,
  author,
  language,
}: {
  post: ReceivedPost;
  author: TimelineAuthor;
  language: EntryLanguage;
}) {
  const ids = useMemo(() => reactionAuthors(post), [post]);
  const { row, limit } = useFittingNames<HTMLElement>(ids, author, language);
  const known = ids.flatMap((id) => {
    const person = author(id);
    return person ? [{ id, ...person }] : [];
  });
  const text = publishedReactionText[language];
  function caption(count: number) {
    const names = known.slice(0, count).map((p) => p.name);
    const rest = ids.length - names.length;
    if (!names.length) return text.participantCount(ids.length);
    return rest
      ? `${names.join(", ")} ${text.andOthers(rest)}`
      : formatList(language, names);
  }
  const hint = caption(known.length);
  const choices = known.length > 1 ? [2, 1] : [1];
  if (!limit) choices.push(0);
  return (
    <strong className="received-authors" ref={row} data-tooltip={hint}>
      <span className="collection-announcement">{hint}</span>
      {choices.map((count) => (
        <span
          key={count}
          data-names={count || undefined}
          aria-hidden="true"
          className={count ? undefined : "received-compact"}
          data-inactive={count !== limit || undefined}
        >
          <span className="timeline-participants">
            {known.slice(0, count || 1).map((person) => (
              <span className="timeline-avatar" key={person.id}>
                {count === limit && (
                  <ProfileAvatar profile={person.profile}>
                    {firstGrapheme(person.name)}
                  </ProfileAvatar>
                )}
              </span>
            ))}
          </span>
          <span>
            {!known.length
              ? reactionCopy[language].members
              : count
                ? caption(count)
                : known[0].name}
          </span>
          {!count && ids.length > 1 && <span>+{ids.length - 1}</span>}
        </span>
      ))}
    </strong>
  );
}

type Model = ReturnType<typeof openReactionList>;
export function ReactionsPane({
  model,
  state,
  language,
  compact,
  team,
  online,
  standalone,
  author,
  channelName,
  seenThrough,
  tabs,
  reading,
  restore,
  openRow,
  close,
}: {
  model: Model;
  state: ReturnType<Model["getSnapshot"]>;
  language: EntryLanguage;
  compact: boolean;
  team: string;
  online: boolean;
  standalone: boolean;
  author: TimelineAuthor;
  channelName: (id: string) => string | undefined;
  seenThrough: number | null;
  tabs: ((prefix: string) => ReactNode) | null;
  reading?: CollectionReading;
  restore: {
    id: string;
    scroll: number;
    openingOrder?: readonly string[];
    offset?: number;
  } | null;
  openRow: (
    id: string,
    button: HTMLButtonElement,
    scroll: number,
    offset?: number,
  ) => void;
  close: () => void;
}) {
  const list = useRef<HTMLElement>(null),
    heading = useRef<HTMLHeadingElement>(null),
    emptyTitle = useRef<HTMLHeadingElement>(null),
    edge = useRef<HTMLButtonElement>(null);
  const readNext = useCollectionPaging(
    model,
    state.items,
    state.edge,
    list,
    edge,
    heading,
  );
  const initial = useRef(restore);
  const showRefresh = usePostCollectionRefresh(state.status);
  // Only a completed local read can distinguish first load from refresh.
  const readingCache =
    !state.hasResponse &&
    (state.status === "idle" || state.status === "loading");
  useCollectionReading(
    list,
    heading,
    initial,
    reading,
    Boolean(reading?.place || initial.current) && waitingForReactionRows(state),
  );
  const label = useId();
  const text = reactionCopy[language],
    common = collectionCopy[language];
  const dates = useSummaryDates(language);
  const today = dates.dayKey.format(Date.now());
  useEffect(() => {
    if (
      !edge.current ||
      !state.next ||
      state.edge !== "idle" ||
      state.status !== "ready"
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
  }, [readNext, state.next, state.status, state.edge]);
  return (
    <aside
      className="mentions-pane reactions-pane"
      data-standalone={standalone || undefined}
      aria-labelledby={label}
    >
      <CollectionHeader
        compact={compact}
        icon={compact ? null : <ReactionIcon />}
        caption={team}
        closeLabel={mentionCopy[language].close}
        close={close}
      >
        <h2 id={label} tabIndex={-1} ref={heading}>
          {compact ? text.both : text.title}
        </h2>
      </CollectionHeader>
      {tabs?.(label)}
      <CollectionScroll
        tab={tabs ? { prefix: label, selected: "reactions" } : undefined}
        pane={list}
        label={text.button}
        preserveLeading
      >
        {!online && state.items.length > 0 && (
          <PanelState variant="stale" role="status" message={text.offline} />
        )}
        {!readingCache && (
          <CollectionReadNotice
            kind="reactions"
            showRefresh={showRefresh}
            status={state.status}
            hasResponse={state.items.length > 0}
            online={online}
            language={language}
            list={list}
            heading={heading}
            refresh={() => void model.revalidate(online)}
          />
        )}
        {state.items.map((post) => {
          const at = post.receivedAt;
          const fresh = seenThrough !== null && at > seenThrough;
          const room =
            channelName(post.channelId) ??
            (language === "ru" ? "Канал" : "Channel");
          const files =
            post.message.trim() && post.attachments
              ? cardFiles(post.attachments).length
              : 0;
          return (
            <button
              key={post.id}
              type="button"
              data-collection-post={post.id}
              className="received-row"
              data-new={fresh || undefined}
              aria-current={
                (restore?.id ?? reading?.currentId) === post.id || undefined
              }
              aria-disabled={!online}
              onClick={(event) => {
                if (online)
                  openRow(
                    post.id,
                    event.currentTarget,
                    list.current?.scrollTop ?? 0,
                    collectionRowOffset(event.currentTarget, list.current),
                  );
              }}
            >
              <ReactionAuthors
                post={post}
                author={author}
                language={language}
              />
              <time
                data-post-timestamp=""
                dateTime={new Date(at).toISOString()}
                title={dates.day.format(at) + ", " + dates.time.format(at)}
              >
                {dates.dayKey.format(at) === today
                  ? dates.time.format(at)
                  : dates.day.format(at)}
                {fresh && (
                  <span className="reaction-new">
                    <span className="collection-announcement">
                      {text.fresh}
                    </span>
                  </span>
                )}
              </time>
              <span className="received-place">
                <span title={room}>{room}</span>
                {post.rootId && <span>· {text.reply}</span>}
                {!!files && (
                  <span>
                    ·{" "}
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      role="img"
                      aria-label={text.files}
                    >
                      <path d="M20 11 11 20a6 6 0 0 1-8-8L13 2a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9" />
                    </svg>{" "}
                    {files}
                  </span>
                )}
              </span>
              <PostSummary post={post} locale={language} />
              <PublishedPostReactions post={post} surface="summary" />
            </button>
          );
        })}
        {state.status === "ready" && !state.items.length && !state.next && (
          <PanelState
            variant="empty"
            title={online ? text.empty : text.device}
            titleRef={emptyTitle}
            message={text.detail}
          />
        )}
        {state.next && (
          <PageEdge
            surface="list"
            loading={state.edge === "loading"}
            failed={state.edge === "storage"}
            description={
              state.edge === "storage"
                ? common.storage
                : state.edge === "loading"
                  ? common.next
                  : undefined
            }
          >
            {state.edge !== "loading" && (
              <button
                type="button"
                ref={edge}
                className="page-edge__action text-action"
                onClick={readNext}
              >
                {state.edge === "storage" ? common.retry : text.load}
              </button>
            )}
          </PageEdge>
        )}
      </CollectionScroll>
    </aside>
  );
}
