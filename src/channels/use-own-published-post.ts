import {
  createContext,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  mergePostChannelMentions,
  withStoredDiscussion,
} from "../mattermost/channel-post-records.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { mutationFailure } from "../mattermost/mutation-error.ts";
import {
  ConfirmedPostHistoryError,
  type ConfirmedPostHistoryRetry,
} from "../mattermost/published-post-mutation.ts";
import type {
  ServerPolicy,
  SidebarPreferences,
} from "../mattermost/workspace-preferences.ts";
import type { channelUploadCapability } from "./channel-upload-policy.ts";
import type {
  ComposerDraftFiles,
  ComposerFiles,
} from "./composer-file-workspace.ts";
import type { TimelineMessage } from "./conversation-rows.ts";
import {
  checkedOwnPostAnchor,
  type PostContent,
  type PublishedPostChannel,
  postContent,
  postFileIds,
  publishedPostActions,
  samePostContent,
} from "./own-post-presentation.ts";
import type { OpenThreadSession } from "./ThreadPane.tsx";
import type { ComposerMentionSource } from "./use-composer-mention-choices.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

function sameThreadSummary(
  a: LocalPost["threadSummary"],
  b: LocalPost["threadSummary"],
) {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    a.replyCount !== b.replyCount ||
    a.lastReplyAt !== b.lastReplyAt
  )
    return false;
  const previous = a.participantIds;
  const next = b.participantIds;
  return (
    previous === next ||
    Boolean(
      previous &&
        next &&
        previous.length === next.length &&
        previous.every((id, i) => id === next[i]),
    )
  );
}

export type PostSurface = "channel" | "thread";
export type PostOpening = {
  post: LocalPost;
  subjectAuthor?: string;
  reopenMenu?: (anchor: HTMLButtonElement) => boolean;
  surface: PostSurface;
  origin: HTMLElement;
  field?: HTMLTextAreaElement;
  row?: HTMLElement | null;
  feed?: HTMLElement | null;
};
type Action = "edit" | "delete" | "history";
type Focus = "field" | "cancel" | "confirm" | "check";
type Problem =
  | "offline"
  | "refused"
  | "expired"
  | "emptyDenied"
  | "permission"
  | "changed"
  | "otherWindow"
  | "kept"
  | "unavailable"
  | "deleted";
export type PostForm = PostOpening & {
  kind: Action;
  key: number;
  fromEdit?: true;
  route: string;
  busy: boolean;
  deletionReplyCount?: number;
  deletionReplyRevision?: number;
  problem?: Problem;
  focus: { target: Focus; sequence: number };
  versions?: Awaited<ReturnType<WorkspaceConnection["readPostEditHistory"]>>;
};
export type PostVerification = {
  opening: PostOpening;
  kind: "edit" | "delete";
  result: "unknown" | "local";
  submitted?: PostContent | string;
  reading?: boolean;
  failed?: boolean;
  autoChecked?: boolean;
  retry?: ConfirmedPostHistoryRetry;
};
export type PostReading =
  | { kind: "post"; post: LocalPost }
  | ({
      post: LocalPost;
      route: string;
      surface?: PostSurface;
    } & (
      | { kind: "deleted" | "removed" }
      | { kind: "unavailable"; deniedAt: number }
    ));

type Settings = {
  claimSource: () => void;
  route: string;
  connection: WorkspaceConnection;
  files: ComposerFiles | null;
  upload: (channelId: string) => ReturnType<typeof channelUploadCapability>;
  userId: string;
  server: ServerPolicy | null;
  keys: SidebarPreferences["composerKeys"];
  online: boolean;
  channelIds: readonly string[];
  threadRootId?: string;
  getChannel: (id: string) => PublishedPostChannel | undefined;
  /** People and groups the edit field may offer after @ in this channel. */
  mentions?: (channelId: string) => ComposerMentionSource | undefined;
  sessionIssue: (issue: "session" | "unauthorized") => void;
  onDeleteRoot: (post: LocalPost) => void;
  channelRoot: (id: string) => LocalPost | undefined;
  threadReader: () => OpenThreadSession["reader"] | undefined;
  visiblePost: (id: string) => PostOpening | undefined;
  composerField: (surface: PostSurface) => HTMLTextAreaElement | null;
  notify: (notice: "edited" | "removed" | "wait") => void;
};

function confirmsEdit(entry: PostVerification | undefined, post: LocalPost) {
  if (entry?.kind !== "edit" || entry.submitted === undefined) return false;
  const observed = postContent(post);
  return typeof entry.submitted === "string"
    ? entry.submitted === observed.message
    : samePostContent(entry.submitted, observed);
}

function postElement(origin: HTMLElement) {
  return origin.closest<HTMLElement>("article[data-post-id]");
}

function postMenu(opening: PostOpening) {
  return (
    opening.row ?? postElement(opening.origin)
  )?.querySelector<HTMLButtonElement>(".timeline-post-actions");
}

function focusReturn(opening: PostOpening, row = false) {
  const target = row ? opening.row : opening.field;
  if (target?.isConnected) {
    if (row) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  } else if (opening.origin.isConnected)
    opening.origin.focus({ preventScroll: true });
  else {
    const menu = postMenu(opening);
    if (menu?.isConnected) menu.focus({ preventScroll: true });
    else if (opening.feed?.isConnected)
      opening.feed.focus({ preventScroll: true });
  }
}

export function useOwnPublishedPost(settings: Settings) {
  const current = useRef(settings);
  useLayoutEffect(() => {
    current.current = settings;
  }, [settings]);
  const [form, setForm] = useState<PostForm | null>(null);
  const foreground = useRef<PostForm | null>(null);
  const draft = useRef("");
  const lastEditFocus = useRef(0);
  const takeEditFocus = useCallback((request: PostForm["focus"]) => {
    if (request.sequence <= lastEditFocus.current) return false;
    lastEditFocus.current = request.sequence;
    return true;
  }, []);
  const focusReturnRequest = useRef<{
    opening: PostOpening;
    route: string;
    row?: boolean;
    menu?: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    const request = focusReturnRequest.current;
    if (!request || form) return;
    focusReturnRequest.current = null;
    if (request.route !== settings.route) return;
    const anchor = request.menu ? postMenu(request.opening) : undefined;
    if (anchor?.isConnected && request.opening.reopenMenu?.(anchor)) return;
    focusReturn(request.opening, request.row);
  });
  const [verifications, setVerifications] = useState(
    new Map<string, PostVerification>(),
  );
  const checks = useRef(verifications);
  const [readings, setReadings] = useState(new Map<string, PostReading>());
  const observed = useRef(readings);
  const operation = useRef<{
    key: number;
    controller: AbortController;
    mutation?: PostVerification;
  } | null>(null);
  const reading = useRef(new Map<string, AbortController>());
  const countedReplyChanges = useRef(new Set<string>());
  const step = useRef(0);
  const writes = useRef(new Set<AbortController>());
  const [asOf, setAsOf] = useState(Date.now);

  function show(value: PostForm | null) {
    foreground.current = value;
    setForm(value);
  }
  function verify(id: string, value: PostVerification | null) {
    const prior = checks.current.get(id)?.retry;
    if (prior && prior !== value?.retry) void prior.dispose().catch(() => {});
    const next = new Map(checks.current);
    if (value) next.set(id, value);
    else next.delete(id);
    checks.current = next;
    setVerifications(next);
  }
  function observe(id: string, value: PostReading) {
    const next = new Map(observed.current).set(id, value);
    observed.current = next;
    setReadings(next);
  }
  function controls(post: LocalPost, now = Date.now()) {
    const { getChannel, userId, server } = current.current;
    return publishedPostActions(
      post,
      userId,
      getChannel(post.channelId),
      server,
      now,
    );
  }
  function revise(value: PostForm, change: Partial<PostForm>, focus?: Focus) {
    show({
      ...value,
      ...change,
      ...(focus && { focus: { target: focus, sequence: ++step.current } }),
    });
  }
  function still(value: PostForm) {
    const next = foreground.current;
    return next?.key === value.key && next.route === current.current.route
      ? next
      : null;
  }
  function close(value: PostForm, focus: boolean | "row" | "menu" = true) {
    if (!still(value) || (value.busy && value.kind !== "history")) return false;
    operation.current?.controller.abort();
    operation.current = null;
    show(null);
    if (focus) {
      if (value.problem === "deleted" || value.problem === "unavailable")
        focusAfterRemoval(value);
      else
        focusReturnRequest.current = {
          opening: value,
          route: value.route,
          row: focus === "row",
          menu: focus === "menu",
        };
    }
    return true;
  }
  function present(id: string, value: PostReading) {
    const previous = observed.current.get(id);
    if (
      previous?.kind === "removed" ||
      previous?.kind === "deleted" ||
      (previous?.kind === "unavailable" && value.kind !== "deleted")
    )
      return;
    if (
      previous?.kind === "post" &&
      value.kind === "post" &&
      previous.post.updateAt > value.post.updateAt
    )
      return;
    observe(id, value);
  }
  function presentSignedPost(original: LocalPost, post: LocalPost) {
    const known = availablePost(original);
    if (!known || post.updateAt < known.updateAt) return known;
    const latest = post.threadSummary
      ? post
      : withStoredDiscussion(post, known);
    present(post.id, { kind: "post", post: latest });
    return latest;
  }
  function focusAfterRemoval(value: PostOpening) {
    const row = value.row ?? postElement(value.origin);
    const feed = row?.closest<HTMLElement>(".timeline-scroll, .thread-window");
    const elements = [
      ...(feed?.querySelectorAll<HTMLElement>(
        "article[data-post-id]:not([data-outgoing])",
      ) ?? []),
    ];
    const index = elements.indexOf(row as HTMLElement);
    const next =
      index < 0
        ? []
        : [...elements.slice(index + 1), ...elements.slice(0, index).reverse()];
    const route = current.current.route;
    const initialFocus = document.activeElement;
    requestAnimationFrame(() => {
      const focus = document.activeElement;
      if (
        route !== current.current.route ||
        feed?.isConnected === false ||
        (focus !== initialFocus && focus !== document.body)
      )
        return;
      const target =
        next.find((node) => node.isConnected) ??
        current.current.composerField(value.surface) ??
        (row?.isConnected ? row : null);
      if (!target?.isConnected) return;
      target.tabIndex =
        target instanceof HTMLTextAreaElement ? target.tabIndex : -1;
      target.focus({ preventScroll: true });
    });
  }
  function removed(value: PostOpening) {
    focusAfterRemoval(value);
    observe(value.post.id, {
      kind: "removed",
      post: value.post,
      route: current.current.route,
    });
    if (value.post.rootId === null) current.current.onDeleteRoot(value.post);
    current.current.notify("removed");
  }
  function start(kind: Action, opening: PostOpening) {
    const prior = foreground.current;
    if (prior?.busy && prior.kind !== "history") {
      current.current.notify("wait");
      return false;
    }
    const known = availablePost(opening.post);
    if (!known) return false;
    const post = withStoredDiscussion(known, opening.post);
    const rights = controls(post);
    if (
      checks.current.has(opening.post.id) ||
      (kind === "edit" && rights.edit !== "open") ||
      (kind === "delete" && !rights.remove) ||
      (kind === "history" && !rights.history)
    )
      return false;
    // Keep an opened root subscribed between actions, including while its
    // timeline is still reading the previous SQLite window.
    if (
      post !== known ||
      (post.rootId === null && !observed.current.has(post.id))
    )
      present(post.id, { kind: "post", post });
    if (prior) close(prior, false);
    const value: PostForm = {
      ...opening,
      post,
      row: postElement(opening.origin),
      feed: opening.origin.closest<HTMLElement>(".timeline-scroll"),
      kind,
      key: ++step.current,
      route: current.current.route,
      busy: false,
      focus: {
        target: kind === "edit" ? "field" : "cancel",
        sequence: ++step.current,
      },
    };
    focusReturnRequest.current = null;
    countedReplyChanges.current.clear();
    draft.current = post.message;
    current.current.claimSource();
    show(value);
    if (kind === "history") void readVersions(value);
    return true;
  }
  async function readVersions(value: PostForm) {
    const live = still(value);
    if (!live || !controls(live.post).history || live.busy) return;
    const controller = new AbortController();
    operation.current = { key: value.key, controller };
    revise(live, { busy: true, problem: undefined });
    try {
      const rows = await current.current.connection.readPostEditHistory(
        value.post,
        controller.signal,
      );
      const next = still(value);
      if (next && !controller.signal.aborted && controls(next.post).history)
        revise(next, {
          versions: [...rows].sort((a, b) => b.timestamp - a.timestamp),
          busy: false,
        });
    } catch (error) {
      const next = still(value);
      if (!next || controller.signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "session" || failure === "unauthorized")
        current.current.sessionIssue(failure);
      revise(next, {
        busy: false,
        problem: failure === "forbidden" ? "refused" : "offline",
      });
    } finally {
      if (operation.current?.controller === controller)
        operation.current = null;
    }
  }
  function returnToEditWithAttachments(value: PostForm, post: LocalPost) {
    if (
      !value.fromEdit ||
      !(postFileIds(post).length || post.attachments?.redactedFileCount)
    )
      return false;
    revise(
      value,
      {
        kind: "edit",
        fromEdit: undefined,
        problem: "otherWindow",
        deletionReplyCount: undefined,
      },
      "field",
    );
    return true;
  }
  function usesSignedDeletionCount(value: PostForm) {
    return (
      value.kind === "delete" &&
      value.post.rootId === null &&
      value.post.userId !== current.current.userId &&
      !availablePost(value.post)?.threadSummary
    );
  }
  function resetDeletionCount() {
    return {
      deletionReplyCount: undefined,
      deletionReplyRevision: ++step.current,
    };
  }
  async function readDeletionReplyCount(value: PostForm, signal: AbortSignal) {
    const { connection, sessionIssue } = current.current;
    function currentConfirmation() {
      const live = still(value);
      return !signal.aborted &&
        live?.kind === "delete" &&
        live.deletionReplyRevision === value.deletionReplyRevision
        ? live
        : undefined;
    }
    try {
      const { post, replyCount } = checkedOwnPostAnchor(
        await connection.readPostAnchor(value.post.id, signal),
        value.post,
      );
      const live = currentConfirmation();
      if (!live) return;
      const latest = post && presentSignedPost(live.post, post);
      if (!latest) return false;
      if (returnToEditWithAttachments(live, latest)) return;
      if (replyCount === undefined) return false;
      revise(live, { deletionReplyCount: replyCount });
      return true;
    } catch (error) {
      if (!currentConfirmation()) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "session" || failure === "unauthorized")
        sessionIssue(failure);
      return false;
    }
  }
  async function submit(value: PostForm, desired?: PostContent) {
    const live = still(value);
    if (
      !live ||
      live.kind === "history" ||
      live.busy ||
      checks.current.has(live.post.id)
    )
      return;
    if (live.problem === "deleted" || live.problem === "unavailable") return;
    const { online, connection } = current.current;
    const rights = controls(live.post);
    if (
      (live.kind === "edit" && rights.edit !== "open") ||
      (live.kind === "delete" && !rights.remove)
    ) {
      revise(
        live,
        {
          problem:
            rights.edit === "expired" && live.kind === "edit"
              ? "expired"
              : "permission",
        },
        live.kind === "edit" ? "field" : "confirm",
      );
      return;
    }
    if (!online) {
      revise(
        live,
        { problem: "offline" },
        live.kind === "edit" ? "field" : "confirm",
      );
      return;
    }
    if (live.kind === "edit" && !desired) return;
    const latestPost = availablePost(live.post);
    if (!latestPost) return;
    const files = rights.own ? desired?.fileIds : postFileIds(latestPost);
    const redacted = (rights.own ? live.post : latestPost).attachments
      ?.redactedFileCount;
    const hasAttachments = Boolean(files?.length || redacted);
    if (
      live.kind === "delete" &&
      !rights.own &&
      returnToEditWithAttachments(live, latestPost)
    )
      return;
    if (desired && !desired.message && !hasAttachments) {
      if (rights.remove)
        revise(
          live,
          {
            kind: "delete",
            fromEdit: true,
            problem: undefined,
            ...resetDeletionCount(),
          },
          "cancel",
        );
      else revise(live, { problem: "emptyDenied" }, "field");
      return;
    }
    const controller = new AbortController();
    const mutation: PostVerification = {
      opening: live,
      kind: live.kind,
      submitted: rights.own ? desired : desired?.message,
      result: "unknown",
    };
    operation.current = { key: value.key, controller, mutation };
    writes.current.add(controller);
    const relevant = () =>
      operation.current?.controller === controller &&
      !controller.signal.aborted &&
      still(value);
    revise(live, { busy: true, problem: undefined });
    try {
      if (live.kind === "edit" && desired) {
        const initial = postContent(latestPost);
        const newFiles =
          rights.own &&
          !samePostContent({ ...desired, message: initial.message }, initial);
        const saved = await connection.editPublishedPostMessage(
          live.post,
          newFiles ? desired : desired.message,
          controller.signal,
        );
        const next = relevant();
        if (!next) return;
        if (
          next.problem === "otherWindow" ||
          next.problem === "deleted" ||
          next.problem === "unavailable"
        ) {
          revise(next, { busy: false });
          return;
        }
        const { kind: _kind, ...post } = saved;
        present(post.id, { kind: "post", post });
        close({ ...next, busy: false }, "row");
        current.current.notify("edited");
      } else {
        await connection.deletePublishedPost(live.post, controller.signal);
        const next = relevant();
        if (!next) return;
        close({ ...next, busy: false }, false);
        removed(next);
      }
    } catch (error) {
      const next = relevant();
      if (!next) {
        if (error instanceof ConfirmedPostHistoryError)
          void error.retry?.dispose().catch(() => {});
        return;
      }
      if (error instanceof ConfirmedPostHistoryError) {
        if (next.kind === "edit" && next.problem === "deleted") {
          revise(next, { busy: false });
          return;
        }
        verify(live.post.id, {
          ...mutation,
          result: "local",
          retry: error.retry,
        });
        close({ ...next, busy: false }, live.kind === "edit");
        if (live.kind === "delete") removed(next);
        return;
      }
      let failure: Awaited<ReturnType<typeof mutationFailure>>;
      try {
        failure = await mutationFailure(error);
      } catch (cause) {
        const issue = workspaceFailure(cause, "network");
        if (relevant() && (issue === "session" || issue === "unauthorized"))
          current.current.sessionIssue(issue);
        failure = { kind: "unconfirmed" };
      }
      const now = relevant();
      if (!now) return;
      if (now.problem === "deleted" || now.problem === "unavailable") {
        revise(now, { busy: false });
        return;
      }
      if (failure.kind === "unconfirmed") {
        verify(live.post.id, mutation);
        revise(
          now,
          {
            busy: false,
            ...(usesSignedDeletionCount(now) && resetDeletionCount()),
          },
          "check",
        );
      } else {
        if (failure.kind === "unauthorized")
          current.current.sessionIssue("unauthorized");
        revise(
          now,
          { busy: false, problem: "refused" },
          live.kind === "edit" ? "field" : "confirm",
        );
      }
    } finally {
      writes.current.delete(controller);
      if (operation.current?.controller === controller)
        operation.current = null;
    }
  }
  async function check(id: string, explicit = true) {
    const entry = checks.current.get(id);
    if (
      !entry ||
      reading.current.has(id) ||
      !current.current.online ||
      (!explicit && entry.autoChecked)
    )
      return;
    const pending = explicit ? entry : { ...entry, autoChecked: true };
    const { connection, route } = current.current;
    const { opening } = pending;
    const checking = foreground.current;
    const owner = new AbortController();
    reading.current.set(id, owner);
    verify(id, { ...pending, reading: true, failed: false });
    const applicable = () =>
      route === current.current.route &&
      reading.current.get(id) === owner &&
      !owner.signal.aborted;
    const confirmedDelete =
      pending.result === "local" && pending.kind === "delete";
    const clearConfirmedDelete = async () => {
      try {
        await pending.retry?.apply(owner.signal);
        if (applicable()) verify(id, null);
      } catch (error) {
        if (!applicable()) return;
        if (error instanceof ConfirmedPostHistoryError && error.retry)
          verify(id, {
            ...pending,
            retry: error.retry,
            reading: false,
            failed: true,
          });
        else {
          const issue = workspaceFailure(error, "storage");
          if (issue === "session" || issue === "unauthorized")
            current.current.sessionIssue(issue);
          verify(id, null);
        }
      }
    };
    const finishUnavailable = (deleted: boolean) => {
      verify(id, null);
      if (confirmedDelete) return;
      const previous = observed.current.get(id);
      deleted ||= previous?.kind === "deleted" || previous?.kind === "removed";
      if (deleted) {
        present(id, {
          kind: "deleted",
          post: opening.post,
          route,
          surface: opening.surface,
        });
      } else {
        observe(id, {
          kind: "unavailable",
          post: opening.post,
          route,
          surface: opening.surface,
          deniedAt: performance.now(),
        });
      }
      const value = foreground.current;
      if (value?.post.id === id)
        revise(
          value,
          { problem: deleted ? "deleted" : "unavailable" },
          explicit ? "cancel" : undefined,
        );
      else if (explicit) focusAfterRemoval(opening);
    };
    try {
      const anchor = checkedOwnPostAnchor(
        await connection.readPostAnchor(id, owner.signal),
        opening.post,
      );
      if (!applicable()) return;
      const { post, replyCount } = anchor;
      if (!post) {
        if (confirmedDelete && anchor.deleted) await clearConfirmedDelete();
        else finishUnavailable(Boolean(anchor.deleted));
        return;
      }
      if (confirmedDelete) {
        verify(id, { ...pending, reading: false, failed: true });
        return;
      }
      const value = foreground.current;
      const watching = value?.post.id === id && value.route === route;
      const confirmed = confirmsEdit(pending, post);
      const previous = samePostContent(
        postContent(opening.post),
        postContent(post),
      );
      verify(id, null);
      const latest = presentSignedPost(opening.post, post);
      if (watching && confirmed) {
        close(
          explicit ? { ...value, field: undefined } : value,
          explicit ||
            postElement(value.origin)?.contains(document.activeElement),
        );
        current.current.notify("edited");
      } else if (watching) {
        const signedCount = usesSignedDeletionCount(value);
        if (signedCount && latest && returnToEditWithAttachments(value, latest))
          return;
        revise(
          value,
          {
            problem: previous ? "kept" : "changed",
            ...(signedCount &&
              value.key === checking?.key &&
              value.deletionReplyRevision ===
                checking.deletionReplyRevision && {
                deletionReplyCount: replyCount,
              }),
          },
          explicit ? "confirm" : undefined,
        );
      } else if (explicit) {
        focusReturnRequest.current = {
          opening: { ...opening, field: undefined },
          route,
        };
      }
    } catch (error) {
      if (!applicable()) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "session" || failure === "unauthorized")
        current.current.sessionIssue(failure);
      if (failure === "forbidden") {
        if (
          confirmedDelete &&
          error instanceof ResponseError &&
          error.response.status === 404
        )
          await clearConfirmedDelete();
        else finishUnavailable(false);
      } else verify(id, { ...pending, reading: false, failed: true });
    } finally {
      if (reading.current.get(id) === owner) reading.current.delete(id);
    }
  }
  const invalidateDeletionCount = useEffectEvent(
    (channelId: string, rootId: string, replyChanges: string[]) => {
      const live = foreground.current;
      if (
        !live ||
        live.post.id !== rootId ||
        live.post.channelId !== channelId ||
        !usesSignedDeletionCount(live)
      )
        return;
      // The signed notice can arrive before history publishes the same reply.
      const seen = countedReplyChanges.current;
      if (replyChanges.every((id) => seen.has(id))) return;
      for (const id of replyChanges) seen.add(id);
      revise(live, resetDeletionCount());
    },
  );
  const onHistory = useEffectEvent<
    Parameters<WorkspaceConnection["subscribeToChannelHistory"]>[1]
  >((source, changes, _order, signedReadStartedAt) => {
    if (
      !changes?.length ||
      [...writes.current].some(({ signal }) => signal === source)
    )
      return;
    const root = foreground.current?.post;
    if (root) {
      const replies = changes.flatMap((change) =>
        change.kind === "save" &&
        !change.cachedProjection &&
        change.channelId === root.channelId &&
        change.rootId === root.id
          ? [change.id]
          : [],
      );
      invalidateDeletionCount(root.channelId, root.id, replies);
    }
    for (const change of changes) {
      const live =
        foreground.current?.post.id === change.id ? foreground.current : null;
      const pending = checks.current.get(change.id);
      const observedPost = observed.current.get(change.id);
      const previous = observedPost?.post;
      const opening =
        live ??
        pending?.opening ??
        (change.kind === "remove"
          ? current.current.visiblePost(change.id)
          : undefined);
      const initial = opening?.post ?? previous;
      if (!initial || initial.channelId !== change.channelId) continue;
      if (pending?.kind === "delete" && pending.result === "local") continue;
      if (change.kind === "remove") {
        reading.current.get(change.id)?.abort();
        reading.current.delete(change.id);
        if (pending) verify(change.id, null);
        present(change.id, {
          kind: "deleted",
          post: initial,
          route: current.current.route,
          surface: opening?.surface,
        });
        if (live?.kind === "history") close(live);
        else if (live) {
          // The editor becomes copy-only. Any signed write still owns its settlement.
          revise(
            live,
            { problem: "deleted" },
            live.kind === "delete" && !live.busy ? "cancel" : undefined,
          );
        }
        continue;
      }
      if (change.rootId !== initial.rootId || change.userId !== initial.userId)
        continue;
      if (observedPost?.kind === "deleted" || observedPost?.kind === "removed")
        continue;
      const prior = previous ?? initial;
      const { kind: _kind, ...saved } = change;
      const post =
        !saved.threadSummary && prior.threadSummary
          ? withStoredDiscussion(saved, prior)
          : saved;
      if (observedPost?.kind === "unavailable") {
        // A signed read begun after our denial is evidence that this post is readable again.
        if (
          signedReadStartedAt !== undefined &&
          signedReadStartedAt > observedPost.deniedAt &&
          source?.aborted !== true
        )
          observe(post.id, { kind: "post", post });
        continue;
      }
      const sameContent =
        change.editAt <= prior.editAt &&
        (change.attachments?.redactedFileCount ?? 0) ===
          (prior.attachments?.redactedFileCount ?? 0) &&
        samePostContent(postContent(prior), postContent(change));
      if (
        change.updateAt < prior.updateAt ||
        (sameContent &&
          sameThreadSummary(post.threadSummary, prior.threadSummary))
      )
        continue;
      present(post.id, { kind: "post", post });
      if (sameContent) continue;
      if (live && live.kind !== "history") {
        if (live.busy) {
          const mutation =
            operation.current?.key === live.key
              ? operation.current.mutation
              : undefined;
          if (confirmsEdit(mutation, post)) {
            if (live.problem === "otherWindow")
              revise(live, { problem: undefined });
          } else revise(live, { problem: "otherWindow" });
          continue;
        }
        if (pending) {
          reading.current.get(post.id)?.abort();
          reading.current.delete(post.id);
          verify(post.id, null);
        }
        if (confirmsEdit(pending, post))
          close({ ...live, busy: false, field: undefined });
        else revise(live, { busy: false, problem: "otherWindow" });
      }
    }
  });
  const retireRoute = useEffectEvent((previous: string) => {
    if (foreground.current && foreground.current.route !== previous) return;
    const active = operation.current;
    if (active?.mutation)
      verify(active.mutation.opening.post.id, active.mutation);
    operation.current?.controller.abort();
    operation.current = null;
    for (const controller of writes.current) controller.abort();
    writes.current.clear();
    for (const [id, owner] of reading.current) {
      owner.abort();
      const pending = checks.current.get(id);
      if (pending?.reading) verify(id, { ...pending, reading: false });
    }
    reading.current.clear();
    show(null);
  });
  useLayoutEffect(() => {
    return () => {
      for (const entry of checks.current.values())
        void entry.retry?.dispose().catch(() => {});
    };
  }, []);
  const { connection, route, online, userId } = settings;
  const channelKey = settings.channelIds.filter(Boolean).join("|");
  useLayoutEffect(() => () => retireRoute(route), [route]);
  useEffect(() => {
    if (!channelKey) return;
    const stops = [...new Set(channelKey.split("|"))].map((id) =>
      connection.subscribeToChannelHistory(
        id,
        onHistory,
        undefined,
        (change) => {
          if (
            (change.kind === "created" || change.kind === "deleted") &&
            change.rootId
          )
            invalidateDeletionCount(id, change.rootId, [
              change.kind === "deleted"
                ? `deleted:${change.postId}`
                : change.postId,
            ]);
        },
      ),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [channelKey, connection]);
  const recover = useEffectEvent(() => {
    for (const [id, entry] of checks.current)
      if (current.current.channelIds.includes(entry.opening.post.channelId))
        void check(id, false);
  });
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current) recover();
    wasOnline.current = online;
  }, [online]);
  const expire = useEffectEvent(() => {
    setAsOf(Date.now());
    const value = foreground.current;
    if (value?.kind === "history" && !controls(value.post).history)
      close(value);
  });
  useEffect(() => {
    if (!form || form.kind === "delete") return;
    const limit = settings.server?.postEditLimitSeconds;
    if (limit === undefined || limit === "-1") return;
    const until =
      BigInt(form.post.createAt) + BigInt(limit) * 1000n - BigInt(Date.now());
    if (until <= 0n) return;
    const timeout = window.setTimeout(
      expire,
      Number(until > 2147483647n ? 2147483647n : until),
    );
    return () => window.clearTimeout(timeout);
  }, [form, settings.server]);

  const presented = form?.route === route ? form : null;
  // A commit may precede the first action, while the timeline still presents
  // an older window. Reconcile the open action as soon as its source rereads.
  const rootAction = presented?.post.rootId === null ? presented : null;
  const channelRoot =
    rootAction?.surface === "channel"
      ? settings.channelRoot(rootAction.post.id)
      : undefined;
  const threadReader =
    rootAction?.surface === "thread" ? settings.threadReader() : undefined;
  const observeSourceRoot = useEffectEvent((row: LocalPost) => {
    const live = foreground.current;
    if (live?.post.id !== row.id || row.threadSummaryObservation === undefined)
      return;
    const known = availablePost(live.post);
    if (!known) return;
    const post = withStoredDiscussion(known, row);
    if (post !== known) present(post.id, { kind: "post", post });
  });
  useLayoutEffect(() => {
    if (channelRoot) observeSourceRoot(channelRoot);
    if (!threadReader) return;
    const reconcile = () => {
      const row = threadReader.getSnapshot().root;
      if (row) observeSourceRoot(row);
    };
    const stop = threadReader.subscribe(reconcile);
    reconcile();
    return stop;
  }, [channelRoot, threadReader]);
  const editPost =
    presented &&
    (presented.kind === "edit" || presented.fromEdit) &&
    presented.problem !== "deleted" &&
    presented.problem !== "unavailable"
      ? presented.post
      : undefined;
  const editKey = editPost ? presented?.key : undefined;
  const workspace = settings.files;
  const [attachments, setAttachments] = useState<{
    key: number;
    workspace: ComposerFiles;
    files: ComposerDraftFiles;
  }>();
  useLayoutEffect(() => {
    if (
      !editPost ||
      editPost.userId !== userId ||
      editKey === undefined ||
      !workspace
    ) {
      setAttachments(undefined);
      return;
    }
    const files = workspace.edit(
      { channelId: editPost.channelId, rootId: editPost.rootId ?? undefined },
      editPost.id,
      postFileIds(editPost),
    );
    setAttachments({ key: editKey, workspace, files });
    return files.close;
  }, [editPost, editKey, workspace, userId]);
  function availablePost(original: LocalPost) {
    const reading = observed.current.get(original.id);
    if (!reading) return original;
    if (reading.kind !== "post") return undefined;
    return reading.post.updateAt >= original.updateAt ? reading.post : original;
  }
  return {
    form: presented,
    takeEditFocus,
    verifications,
    readings,
    availablePost,
    verificationSurface: (post: LocalPost): PostSurface =>
      settings.threadRootId === (post.rootId ?? post.id) ? "thread" : "channel",
    route,
    controls: (post: LocalPost) =>
      publishedPostActions(
        post,
        settings.userId,
        settings.getChannel(post.channelId),
        settings.server,
        Math.max(asOf, Date.now()),
      ),
    start,
    online,
    keys: settings.keys,
    maxPostSize: settings.server?.maxPostSize,
    mentions: (post: LocalPost) => settings.mentions?.(post.channelId),
    sessionIssue: settings.sessionIssue,
    emojiAccount: connection,
    editFiles:
      attachments &&
      attachments.key === editKey &&
      attachments.workspace === workspace
        ? attachments.files
        : undefined,
    upload: settings.upload,
    readFiles: connection.readPostFiles,
    seconds: settings.server?.postEditLimitSeconds,
    close: () => (presented ? close(presented) : false),
    cancelDelete: () => {
      if (!presented || presented.busy) return;
      if (
        presented.fromEdit &&
        presented.problem !== "deleted" &&
        presented.problem !== "unavailable"
      )
        revise(presented, { kind: "edit", problem: undefined }, "field");
      else close(presented, "menu");
    },
    draftText: () => draft.current,
    editMessage(form: PostForm, message: string) {
      const live = still(form);
      if (!live || live.busy || checks.current.has(live.post.id)) return false;
      draft.current = message;
      return true;
    },
    submit,
    check,
    readVersions,
    readDeletionReplyCount,
    currentDeletionReplyCount: (value: PostForm) =>
      availablePost(value.post)?.threadSummary?.replyCount ??
      still(value)?.deletionReplyCount,
  };
}

// The heading and the body must use the same revision. Keep the editor at its
// opening geometry while a receipt or another window updates the saved post.
export function timelinePostRevision(
  stored: TimelineMessage,
  own: Pick<ReturnType<typeof useOwnPublishedPost>, "form" | "readings"> | null,
  surface: PostSurface,
) {
  const reading = !stored.outgoing ? own?.readings.get(stored.id) : undefined;
  const form = own?.form;
  const edit =
    form?.post.id === stored.id &&
    form.surface === surface &&
    (form.kind === "edit" || form.fromEdit)
      ? form
      : null;
  const body: TimelineMessage =
    edit?.post ??
    (!stored.outgoing &&
    reading?.kind === "post" &&
    reading.post.updateAt >= stored.updateAt
      ? reading.post
      : stored);
  return { body, reading, edit };
}

// Grouping needs only the revision. Merge independently observed metadata
// once per displayed revision, keeping mentions frozen during inline editing.
export function timelinePostPresentation(
  stored: TimelineMessage,
  body: TimelineMessage,
  editing: boolean,
): TimelineMessage {
  if (body === stored || stored.outgoing || body.outgoing) return body;
  return withStoredDiscussion(
    editing ? body : mergePostChannelMentions(body, body, stored, false),
    stored,
  );
}

export function retainPostRows(
  rows: readonly TimelineMessage[],
  readings: ReadonlyMap<string, PostReading>,
  scope: {
    route: string;
    surface: PostSurface;
    channelId: string;
    rootId?: string;
  },
) {
  const additional: TimelineMessage[] = [];
  for (const entry of readings.values()) {
    if (entry.kind !== "deleted" && entry.kind !== "unavailable") continue;
    const { post } = entry;
    if (
      entry.route === scope.route &&
      entry.surface === scope.surface &&
      post.channelId === scope.channelId &&
      (scope.surface === "channel" || post.rootId === scope.rootId) &&
      !rows.some(({ id }) => id === post.id)
    )
      additional.push(post);
  }
  if (
    !additional.length &&
    !rows.some(
      ({ id, outgoing }) => !outgoing && readings.get(id)?.kind === "removed",
    )
  )
    return rows;
  const visible = rows.filter(
    ({ id, outgoing }) => outgoing || readings.get(id)?.kind !== "removed",
  );
  for (const post of additional) {
    const index = visible.findIndex(
      (candidate) => candidate.createAt > post.createAt,
    );
    visible.splice(index === -1 ? visible.length : index, 0, post);
  }
  return visible;
}

export const OwnPublishedPost = createContext<ReturnType<
  typeof useOwnPublishedPost
> | null>(null);
