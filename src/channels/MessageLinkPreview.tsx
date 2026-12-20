import {
  createContext,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import { releaseErrorBody } from "../mattermost/account-directory-error.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import { temporaryHistoryFailure } from "../mattermost/history-read-failure.ts";
import type {
  IntegrationCard,
  LinkPreview,
} from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { quoteForOpening } from "../mattermost/saved-permalink-quotes.ts";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import { useAccountHourCycle } from "./display-preferences.ts";
import { BotBadge, postAuthor, WebhookIcon } from "./PostAuthor.tsx";
import { PostBodyDisclosure } from "./PostBodyDisclosure.tsx";
import {
  MediaPreferences,
  PostImageDisclosure,
} from "./PostImageDisclosure.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import {
  PublishedCardImage,
  type useVisibleCardImages,
} from "./PublishedCardImages.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import { PublishedMentionChannel } from "./PublishedMention.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import {
  PublishedLinkNavigation,
  PublishedPostLink,
} from "./PublishedPostLink.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { initials } from "./profile-initials.ts";
import { publishedLinkTarget } from "./published-link-target.ts";
import { publishedPostDocument } from "./published-post-document.ts";
import { publishedPostPreview } from "./published-post-summary.ts";
import { retryDelay } from "./read-state-checks.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./message-media.css";

export const PermalinkAccount = createContext<{
  connection: Pick<
    WorkspaceConnection,
    | "readPermalinkPost"
    | "subscribeToChannelHistory"
    | "readSavedProfiles"
    | "readConversationRecipient"
  >;
  online: boolean;
  nameFormat: NameFormat;
  team: string;
  timeZone?: string;
} | null>(null);
type Reference = Extract<LinkPreview, { kind: "permalink" }>;
function openingQuote(reference: Reference, format: NameFormat | undefined) {
  const saved = format !== undefined && quoteForOpening(reference);
  if (!saved) return undefined;
  return {
    ...saved,
    name: saved.profile ? teammateName(saved.profile, format) : "",
  };
}
// Wait for the deadline first. Only failed quotes need an observer, and
// offscreen quotes do not keep waking up during a prolonged outage.
function waitForQuoteRetry(
  deadline: number,
  element: () => HTMLElement | null,
  retry: () => void,
) {
  let observer: IntersectionObserver | undefined;
  let stopped = false;
  function cancel() {
    stopped = true;
    clearTimeout(timer);
    observer?.disconnect();
  }
  function resume() {
    if (stopped) return;
    cancel();
    retry();
  }
  const timer = setTimeout(
    () => {
      const node = element();
      if (!node || typeof IntersectionObserver === "undefined") {
        resume();
        return;
      }
      // The host survives transitions between a placeholder and a card.
      const host = node.closest(".published-post-cards") ?? node;
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.at(-1)?.isIntersecting) resume();
        },
        {
          root: host.closest(".thread-feed, .timeline-scroll"),
          rootMargin: "240px 0px",
        },
      );
      observer.observe(host);
    },
    Math.max(0, deadline - Date.now()),
  );
  return cancel;
}

function Permalink({
  reference,
  language,
}: {
  reference: Reference;
  language: EntryLanguage;
}) {
  const hourCycle = useAccountHourCycle();
  const { statusProfiles, workspace } = useContext(ProfileCardSettings);
  const account = useContext(PermalinkAccount),
    navigation = useContext(PublishedLinkNavigation);
  const initialReference = useRef(reference);
  const [deleted, setDeleted] = useState(false);
  const connection = account?.connection;
  const nameFormat = account?.nameFormat;
  const isOnline = useEffectEvent(() => Boolean(account?.online));
  const connectivity = useRef<((online: boolean) => void) | null>(null);
  const [quoted, setQuoted] = useState<
    | {
        post: LocalPost;
        name: string;
        profile?: ProfileAvatarIdentity;
      }
    | undefined
  >(() => openingQuote(reference, account?.nameFormat));
  const placeholder = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  // Permalink is keyed by account and source, not network connectivity.
  const access = useRef({ member: true, team: true });
  const backoff = useRef({ at: 0, delay: 1000 });
  const reveal = useRef(false);
  const { channelId, postId, channelType, team } = reference;
  useLayoutEffect(() => {
    // Deletion is final for this keyed source, even across reconnects.
    if (deleted) return;
    const visibility = access.current;
    const canRead = () => visibility.team && visibility.member;
    const seed = canRead()
      ? openingQuote(initialReference.current, nameFormat)
      : undefined;
    setQuoted(seed);
    if (!connection || !nameFormat) return;
    const api = connection;
    const format = nameFormat;
    let online = isOnline();
    const owner = new AbortController();
    let revision = 0;
    let projecting: AbortController | undefined;
    let interrupted = false;
    let accessPending = false;
    let checking:
      | { controller: AbortController; localChanged: boolean }
      | undefined;
    let cancelRetry: (() => void) | undefined;
    function scheduleRetry() {
      if (cancelRetry || !online) return;
      cancelRetry = waitForQuoteRetry(
        backoff.current.at,
        () => card.current ?? placeholder.current,
        () => {
          cancelRetry = undefined;
          // A delayed access decision must pass through visibility again.
          if (!accessPending) backoff.current.at = 0;
          read(true);
        },
      );
    }
    let sourcePost = seed?.post;
    function getPost(remote: boolean, signal = owner.signal) {
      return api.readPermalinkPost(
        channelId,
        postId,
        remote,
        signal,
        ["O", "P"].includes(channelType) ? team : undefined,
      );
    }
    async function project(
      post: LocalPost | null,
      current: () => boolean,
      signal?: AbortSignal,
    ) {
      if (!current()) return;
      if (!post) {
        setQuoted(undefined);
        return;
      }
      sourcePost = post;
      const query = { ids: [post.userId], usernames: [] };
      // Author metadata is optional once the post itself is authorized.
      const saved = await api.readSavedProfiles(query).catch(() => undefined);
      if (!current()) return;
      const author = saved?.profiles[post.userId];
      const marker = placeholder.current;
      if (marker) {
        const pane = marker.closest(".thread-feed, .timeline-scroll");
        const bounds = pane?.getBoundingClientRect();
        const top = marker.getBoundingClientRect().top;
        reveal.current = !!bounds && top >= bounds.top && top < bounds.bottom;
      }
      setQuoted({
        post,
        profile: author,
        name: author ? teammateName(author, format) : "",
      });
      if (!signal || signal.aborted || (author && !statusProfiles)) return;
      try {
        const found = await api.readConversationRecipient(
          { kind: "user-id", id: post.userId },
          signal,
        );
        if (!current() || signal.aborted) return;
        if (!found) setQuoted({ post, name: "" });
        else if (!author)
          setQuoted({
            post,
            profile: found,
            name: teammateName(found, format),
          });
      } catch (error) {
        if (error instanceof ResponseError) await releaseErrorBody(error);
      }
    }
    // A signed check supersedes local reads when it returns a decision,
    // not when it starts. A slow SQLite opening can outlive a network retry.
    function projection(controller?: AbortController) {
      projecting?.abort();
      projecting = controller;
      const version = ++revision;
      // Connectivity can cancel the author GET without revoking a signed
      // body still waiting for its local profile. Revocations bump revision.
      return () => version === revision && !owner.signal.aborted;
    }
    async function saved() {
      const current = projection();
      try {
        const post = await getPost(false);
        if (!current()) return;
        accessPending = false;
        // A newer history notice can supersede a cutoff read. Every saved
        // read must respect loss of a previously available body.
        if (sourcePost && !post) {
          invalidate();
          return;
        }
        if (interrupted && post && !checking) read(true);
        await project(post, current);
      } catch {
        if (current()) {
          if (accessPending) invalidate();
          else setQuoted(undefined);
        }
      }
    }
    async function check() {
      if (!online) return;
      // The deadline or a reconnect may precede the saved access decision.
      if (accessPending) {
        interrupted = true;
        return;
      }
      interrupted = false;
      if (backoff.current.at) return scheduleRetry();
      checking?.controller.abort();
      const attempt = {
        controller: new AbortController(),
        localChanged: false,
      };
      checking = attempt;
      let post: LocalPost | null;
      try {
        post = await getPost(true, attempt.controller.signal);
      } catch (error) {
        if (error instanceof ResponseError) void releaseErrorBody(error);
        if (checking !== attempt || owner.signal.aborted) return;
        if (!temporaryHistoryFailure(error)) {
          invalidate();
          return;
        }
        checking = undefined;
        const { delay } = backoff.current;
        backoff.current = {
          at: Date.now() + retryDelay(error, delay),
          delay: Math.min(30000, delay * 2),
        };
        scheduleRetry();
        // A commit received during the GET may already have the new body.
        if (attempt.localChanged) void saved();
        return;
      }
      if (checking !== attempt || owner.signal.aborted) return;
      checking = undefined;
      backoff.current.delay = 1000;
      const current = projection(attempt.controller);
      try {
        await project(post, current, attempt.controller.signal);
      } catch {
        if (current()) setQuoted(undefined);
      }
    }
    function read(remote: boolean) {
      if (!canRead() || owner.signal.aborted) return;
      if (remote) void check();
      else if (checking) checking.localChanged = true;
      else void saved();
    }
    function abortRead() {
      projecting?.abort();
      checking?.controller.abort();
      checking = undefined;
    }
    function clearProjection() {
      abortRead();
      revision++;
      setQuoted(undefined);
    }
    function invalidate() {
      accessPending = false;
      interrupted = false;
      cancelRetry?.();
      cancelRetry = undefined;
      backoff.current = { at: 0, delay: 1000 };
      clearProjection();
    }
    function recheckAccess() {
      // Successive notices can supersede each other's saved reads.
      interrupted ||= !!checking;
      clearProjection();
      if (!canRead() || owner.signal.aborted) return;
      // Fence any captured snapshot, but preserve Retry-After. A new
      // membership-checked read can restore the body during backoff.
      accessPending = !!sourcePost;
      if (!sourcePost && interrupted) read(true);
      void saved();
    }
    function removed(ids: string[]) {
      if (
        ids.includes(postId) ||
        (sourcePost?.rootId && ids.includes(sourcePost.rootId))
      ) {
        owner.abort();
        invalidate();
        setDeleted(true);
        return true;
      }
      if (ids.length && !sourcePost) {
        recheckAccess();
        return true;
      }
      return false;
    }
    const unsubscribe = connection.subscribeToChannelHistory(
      channelId,
      (source, changes, _order, _started, reaction, access) => {
        if (reaction && !changes?.length && !access?.length) return;
        if (
          access?.some(
            (item) =>
              "postId" in item &&
              (item.postId === postId ||
                (item.kind === "unavailable" &&
                  item.postId === sourcePost?.rootId)),
          )
        ) {
          invalidate();
          return;
        }
        if (
          removed(
            changes
              ?.filter((row) => row.kind === "remove")
              .map((row) => row.id) ?? [],
          )
        )
          return;
        if (
          access?.some((item) => {
            if (item.kind === "unavailable") return !sourcePost;
            if (item.kind !== "cutoff") return false;
            // A thread boundary applies to its root, which can be
            // older than the quoted reply. SQLite checks both.
            return (
              !sourcePost ||
              (item.rootId
                ? item.rootId === sourcePost.rootId || item.rootId === postId
                : sourcePost.createAt <= item.time)
            );
          })
        ) {
          recheckAccess();
          return;
        }
        if (
          source === owner.signal ||
          (source && source === checking?.controller.signal)
        )
          return;
        if (!changes || changes.some((row) => row.id === postId)) read(false);
      },
      undefined,
      (change) => {
        if (change.kind === "roster") {
          if (channelType !== "O" && channelType !== "P") return;
          const previous = visibility.team;
          visibility.team = change.teams.has(team);
          if (!visibility.team) invalidate();
          else if (!previous) read(online);
        } else if (change.kind === "deleted") {
          removed([change.postId]);
        } else if (change.kind === "left") {
          visibility.member = false;
          invalidate();
        } else if (change.kind === "joined") {
          visibility.member = true;
          read(online);
        } else if (
          change.kind === "reconcile" ||
          (change.kind === "edited" && change.postId === postId)
        ) {
          read(online);
        }
      },
    );
    // Connectivity only affects remote work. Keep the mounted quote and
    // its source subscription, including any revocations received offline.
    connectivity.current = (available) => {
      if (online === available) return;
      online = available;
      if (online) read(true);
      else {
        cancelRetry?.();
        cancelRetry = undefined;
        const changed = checking?.localChanged;
        abortRead();
        if (changed) read(false);
      }
    };
    if (online) read(true);
    if (!seed && canRead() && !owner.signal.aborted) void saved();
    return () => {
      connectivity.current = null;
      cancelRetry?.();
      abortRead();
      unsubscribe();
      owner.abort();
    };
  }, [
    deleted,
    connection,
    nameFormat,
    channelId,
    postId,
    channelType,
    team,
    statusProfiles,
  ]);
  useLayoutEffect(() => {
    connectivity.current?.(Boolean(account?.online));
  }, [account?.online]);
  if (!navigation) return null;
  if (!quoted)
    return (
      <span
        ref={placeholder}
        className="pending-message-quote"
        aria-hidden="true"
      />
    );
  const author = postAuthor(
    quoted.post,
    quoted,
    workspace?.policy?.server.value,
  );
  const excerpt =
    quoted.post.cards?.length && !publishedPostDocument(quoted.post).length
      ? publishedPostPreview(quoted.post)
      : undefined;
  const href =
    navigation.serverUrl.replace(/\/$/, "") +
    "/" +
    encodeURIComponent(
      ["D", "G"].includes(reference.channelType)
        ? (account?.team ?? reference.team)
        : reference.team,
    ) +
    "/pl/" +
    reference.postId;
  return (
    <div
      ref={card}
      className="message-link-card message-quote"
      data-quote-enter={reveal.current || undefined}
    >
      <PublishedPostLink
        target={publishedLinkTarget(href)}
        label={author.name || href}
      >
        <span className="quote-author">
          <span
            className="quote-avatar"
            data-webhook={author.showWebhookIcon || undefined}
            aria-hidden="true"
          >
            {author.showWebhookIcon ? (
              <WebhookIcon size={18} />
            ) : (
              <ProfileAvatar profile={quoted.profile}>
                {initials(quoted.name)}
              </ProfileAvatar>
            )}
          </span>
          <span className="quote-byline">
            {author.name && (
              <span>
                <CustomStatusName
                  person={author.statusProfile}
                  language={language}
                >
                  {author.name}
                </CustomStatusName>
              </span>
            )}{" "}
            {author.bot && <BotBadge language={language} />}{" "}
            <time dateTime={new Date(quoted.post.createAt).toISOString()}>
              {new Date(quoted.post.createAt).toLocaleString(language, {
                day: "numeric",
                month: "short",
                hour: "numeric",
                hourCycle,
                timeZone: account?.timeZone,
                minute: "2-digit",
              })}
            </time>
          </span>
        </span>
      </PublishedPostLink>
      <PublishedMentionChannel channelId={reference.channelId}>
        <PostBodyDisclosure locale={language} maxHeight={110}>
          {excerpt ? (
            <div>
              <PublishedCompactText content={excerpt} resolveMentions={false} />
            </div>
          ) : (
            <PublishedPostBody
              source={quoted.post}
              message={quoted.post.message}
              locale={language}
              authorName={author.name ?? ""}
            />
          )}
        </PostBodyDisclosure>
      </PublishedMentionChannel>
      {reference.channelName && (
        <small>
          {language === "ru" ? "Видно участникам" : "Visible to members of"} ~
          {reference.channelName}
        </small>
      )}
    </div>
  );
}

export function MessageLinkPreview({
  card,
  post,
  images,
  language,
}: {
  images: ReturnType<typeof useVisibleCardImages>;
  card: IntegrationCard;
  post: Pick<LocalPost, "id" | "channelId" | "updateAt">;
  language: EntryLanguage;
}) {
  const prefs = useContext(MediaPreferences);
  const embed = card.linkPreview;
  if (!embed) return null;
  if (embed.kind === "permalink")
    return (
      <Permalink
        key={JSON.stringify([
          prefs.scope,
          embed.team,
          embed.channelType,
          embed.channelId,
          embed.postId,
        ])}
        reference={embed}
        language={language}
      />
    );
  if (embed.kind === "opengraph" && !prefs.linkPreviews) return null;
  const label = card.title ?? (language === "ru" ? "Изображение" : "Image");
  const graphic = card.image && images && (
    <PublishedCardImage
      key={JSON.stringify([images.postKey, card.image.url])}
      images={images}
      card={0}
      role="image"
      hint={card.image.metadata}
      label={label}
      locale={language}
      site={embed.kind === "opengraph" ? embed.href : undefined}
    />
  );
  return (
    <div
      className={
        embed.kind === "opengraph" ? "message-link-card" : "message-image-link"
      }
    >
      {embed.kind === "opengraph" && (
        <>
          {card.authorName && <small>{card.authorName}</small>}
          <PublishedPostLink
            target={publishedLinkTarget(embed.href)}
            label={label}
          >
            <strong>{label}</strong>
          </PublishedPostLink>
          {card.text && <p>{card.text}</p>}
        </>
      )}
      {graphic && (
        <PostImageDisclosure
          key={graphic.key}
          retain={embed.kind === "opengraph"}
          language={language}
          postId={post.id}
          place="embed"
          label={label}
          eligible={
            embed.kind === "image" ||
            Boolean(
              card.image?.metadata &&
                card.image.metadata.width >= 150 &&
                card.image.metadata.width / card.image.metadata.height >= 4 / 3,
            )
          }
        >
          {graphic}
        </PostImageDisclosure>
      )}
    </div>
  );
}
