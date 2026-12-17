import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  type AccountThreadReads,
  sameUnreadBoundary,
  type ThreadMarkPost,
  type ThreadReadReply,
  type ThreadReadVisit,
  type ThreadReadWindow,
} from "../mattermost/thread-read-coordination.ts";
import { retryDelay } from "./read-state-checks.ts";
import type { openThreadFollowControl } from "./thread-follow-control.ts";
import type { ThreadOpeningMark as Mark } from "./thread-inbox.ts";
import type { ThreadInboxModel } from "./use-workspace-thread-inbox.ts";
import {
  mayKeepCache,
  temporaryHistoryFailure,
  workspaceFailure,
} from "./workspace-data.ts";

type Following = ReturnType<typeof openThreadFollowControl>;

type Attempt = NonNullable<ReturnType<ThreadReadVisit["getUncertainty"]>>;
type VisibleWindow = ThreadReadWindow & { atEnd: boolean };

function sameReadPosition(a: Mark, b: Mark) {
  return (
    a.lastViewedAt === b.lastViewedAt && a.unreadReplies === b.unreadReplies
  );
}

// A jump to the latest page leaves earlier unread replies outside the window.
// Only the original signed count can account for that prefix. Never increase
// it from a recovery GET: a new reply can share the last visible timestamp.
function earlierUnread(mark: Mark | undefined, window: ThreadReadWindow) {
  const first = window.rows[0];
  if (
    !mark ||
    !window.hasEarlier ||
    !first ||
    first.createAt <= mark.lastViewedAt ||
    mark.lastReplyAt !== window.through ||
    mark.unreadReplies <= window.rows.length
  )
    return;
  return {
    before: first.createAt,
    count: mark.unreadReplies - window.rows.length,
  };
}

function coversUnread(attempt: Attempt, mark: Mark, window: ThreadReadWindow) {
  const prefix = attempt.recovery?.earlierUnread;
  const verified = window.rows.filter(
    (row) =>
      row.createAt > mark.lastViewedAt &&
      (!prefix || row.createAt >= prefix.before),
  ).length;
  return (
    (mark.lastReplyAt ?? 0) <= window.through &&
    verified + (prefix?.count ?? 0) >= mark.unreadReplies
  );
}

function canRepeatView(
  attempt: Attempt,
  mark: Mark | undefined,
  window: VisibleWindow,
) {
  return Boolean(
    mark &&
      sameUnreadBoundary(attempt, mark) &&
      attempt.recovery?.through &&
      window.atEnd &&
      window.through >= attempt.recovery?.through &&
      window.through > mark.lastViewedAt &&
      coversUnread(attempt, mark, window),
  );
}

export function useThreadActionState(
  reads: AccountThreadReads | undefined,
  rootId: string,
) {
  return useSyncExternalStore(
    useCallback(
      (listener) => reads?.subscribeActions(rootId, listener) ?? (() => {}),
      [reads, rootId],
    ),
    () => reads?.actionState(rootId) ?? "ready",
  );
}

export function useThreadPaneRead(
  reads: AccountThreadReads | undefined,
  inbox: ThreadInboxModel | null | undefined,
  teamId: string,
  channelId: string,
  rootId: string,
  initial: Mark | undefined,
  online: boolean,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  session: RefObject<{ following?: Following } | null>,
) {
  const actionState = useThreadActionState(reads, rootId);
  const [visit, setVisit] = useState<ThreadReadVisit>();
  const [opening] = useState(() => {
    const page = inbox?.getSnapshot().page;
    const row = page?.rows?.find(
      (row) => row.id === rootId && row.post?.channelId === channelId,
    );
    // A hidden or revalidating list can still contain the pre-notification mark.
    return {
      confirmed:
        online &&
        initial &&
        page?.status === "ready" &&
        row &&
        inbox?.hasCurrentMembership(row)
          ? row
          : undefined,
      cached: row ?? initial,
    };
  });
  const listed = opening.confirmed;
  const [observation, setObservation] = useState<
    Mark | "missing" | "unavailable" | null
  >();
  const [manual, setManual] = useState<{
    status:
      | "writing"
      | "confirmed"
      | "unknown"
      | "checked"
      | "refused"
      | "offline";
    postId?: string;
    mark?: Mark;
  }>();
  const [commandMark, setCommandMark] = useState<Mark>();
  const manualPending = useRef(false);
  const denied = useSyncExternalStore(
    useCallback(
      (listener) => inbox?.subscribe(listener) ?? (() => {}),
      [inbox],
    ),
    () => inbox?.isRootDenied(rootId) ?? false,
  );
  useLayoutEffect(() => {
    if (denied) visit?.revoke();
  }, [denied, visit]);
  useLayoutEffect(() => {
    if (!inbox || !reads) return;
    let atSend: ReturnType<Following["getSnapshot"]> | undefined;
    const active = reads.visit(
      { teamId, channelId, rootId },
      (mark, postId, checked) => {
        if (postId && !checked)
          session.current?.following?.confirmUnread(atSend);
        setCommandMark(mark ?? undefined);
        setManual({
          status: checked ? "checked" : "confirmed",
          mark: mark ?? undefined,
          postId,
        });
      },
      () => {
        atSend = session.current?.following?.getSnapshot();
      },
    );
    setVisit(active);
    return () => {
      if (inbox.isRootUnavailable(rootId)) active.revoke();
      active.detach();
    };
  }, [reads, inbox, teamId, channelId, rootId, session]);

  const handleError = useCallback(
    (error: unknown, active: ThreadReadVisit, onRevoked?: () => void) => {
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      else if (
        error instanceof ResponseError &&
        error.response.status === 403
      ) {
        onRevoked?.();
        active.revoke();
        inbox?.revokeRoot(rootId);
      }
    },
    [inbox, rootId, sessionIssue],
  );

  const manualObserved =
    manual?.status === "confirmed" || manual?.status === "checked";
  useEffect(() => {
    if (!online) {
      if (observation === null) setObservation(undefined);
      return;
    }
    if (
      !visit ||
      manualObserved ||
      listed ||
      observation !== undefined ||
      denied ||
      visit.getAutoReview()
    )
      return;
    const request = new AbortController();
    const observe = inbox?.beginMembershipRead();
    void visit.observe(request.signal).then(
      (mark) => {
        if (request.signal.aborted) return;
        const winner =
          mark && observe
            ? observe(mark, Boolean(opening.cached && mark.unreadReplies === 0))
            : mark;
        setObservation(winner ?? "missing");
      },
      (error: unknown) => {
        if (request.signal.aborted) return;
        handleError(error, visit);
        // A missing membership does not establish a read boundary. The
        // user can still explicitly mark the last accessible reply unread.
        setObservation(
          error instanceof ResponseError && error.response.status === 404
            ? "missing"
            : mayKeepCache(workspaceFailure(error, "network"))
              ? null
              : "unavailable",
        );
      },
    );
    return () => request.abort();
  }, [
    online,
    visit,
    listed,
    manualObserved,
    observation,
    denied,
    handleError,
    inbox,
    opening,
  ]);

  async function confirmView(
    signal: AbortSignal,
    readWindow: () => VisibleWindow,
    reply?: ThreadReadReply,
    recovery?: Attempt,
  ) {
    if (!inbox || !visit || !online || inbox.isRootUnavailable(rootId)) return;
    let through: number | undefined;
    let atEnd: boolean | undefined;
    let previewMembership: ReturnType<typeof inbox.currentMembership>;
    let finishPreview: ReturnType<typeof inbox.previewReadRow>;
    const prepareWindow = () => {
      const window = readWindow();
      const next =
        window.readAt ?? Math.max(reply?.createAt ?? 0, window.through);
      const membership = inbox.currentMembership(rootId);
      if (
        next !== through ||
        window.atEnd !== atEnd ||
        membership !== previewMembership
      ) {
        atEnd = window.atEnd;
        through = next;
        previewMembership = membership;
        const previous = finishPreview;
        finishPreview = atEnd
          ? inbox.previewReadRow(
              rootId,
              through,
              Boolean(membership?.unreadReplies),
            )
          : undefined;
        previous?.();
      }
      const previousViewedAt = membership?.lastViewedAt;
      if (recovery) {
        // The account queue may have waited for a bulk read or a different view.
        if (!canRepeatView(recovery, membership, window))
          throw new DOMException("Thread recovery superseded", "AbortError");
        return {
          ...window,
          previousViewedAt,
          readAt: recovery.recovery?.readAt ?? next + 1,
        };
      }
      const latest = membership?.lastReplyAt;
      return !window.atEnd || (latest !== undefined && latest > next)
        ? { ...window, previousViewedAt, readAt: next }
        : {
            ...window,
            previousViewedAt,
            earlierUnread: earlierUnread(membership, window),
          };
    };
    const checkBeforeRead = async (active: AbortSignal, queued: boolean) => {
      // A late PUT or bulk write can settle after the recovery GET. Observe
      // again inside the queue before choosing a timestamp for the retry.
      let membership =
        recovery && queued ? undefined : inbox.currentMembership(rootId);
      while (!membership) {
        const accept = inbox.beginMembershipRead();
        const observed = await visit.observe(active);
        active.throwIfAborted();
        if (!observed || !visit.isCurrent())
          throw new DOMException("Thread visit ended", "AbortError");
        accept(observed);
        membership = inbox.currentMembership(rootId);
        if (recovery && membership && !sameReadPosition(membership, observed))
          membership = undefined;
      }
      if (recovery && !sameUnreadBoundary(recovery, membership))
        return membership;
      const window = readWindow();
      if (
        window.readAt !== undefined &&
        window.readAt <= membership.lastViewedAt
      )
        return membership;
      const visibleThrough =
        window.readAt ?? Math.max(reply?.createAt ?? 0, window.through);
      if (
        membership.lastReplyAt !== undefined &&
        membership.lastReplyAt > visibleThrough &&
        membership.lastViewedAt >= visibleThrough
      )
        return membership;
      if (
        !membership.unreadReplies &&
        (!reply || reply.createAt <= membership.lastViewedAt)
      )
        return membership;
    };
    try {
      const outcome = await visit.auto(
        signal,
        reply,
        prepareWindow,
        checkBeforeRead,
        recovery,
      );
      if (outcome.kind === "confirmed" && !inbox.isRootUnavailable(rootId)) {
        if (finishPreview) finishPreview(outcome.mark, through);
        else
          void inbox.confirmRead(
            outcome.mark,
            through,
            null,
            previewMembership,
          );
        const accepted = inbox.latestMembership(rootId) ?? outcome.mark;
        if (recovery && through === undefined) setObservation(outcome.mark);
        setCommandMark(accepted);
        return accepted;
      }
      if (outcome.kind === "unknown") {
        if (visit.isCurrent()) handleError(outcome.error, visit);
      } else if ("error" in outcome && outcome.error !== undefined)
        throw outcome.error;
    } catch (error) {
      if (visit.isCurrent()) {
        handleError(error, visit);
        if (reply && !inbox.isRootUnavailable(rootId))
          void inbox.refreshReadState();
      }
      throw error;
    } finally {
      if (finishPreview) finishPreview();
    }
  }

  async function markFromPost(post: ThreadMarkPost) {
    if (
      !visit ||
      !inbox ||
      manualPending.current ||
      reads?.actionState(rootId) === "pending" ||
      inbox.isRootUnavailable(rootId)
    )
      return;
    if (!online) {
      setManual((old) => ({ ...old, status: "offline" }));
      return;
    }
    const previous = visit.getUncertainty();
    if (
      previous &&
      reads?.actionState(rootId) === "check" &&
      visit.getAutoReview()?.kind !== "observed"
    ) {
      setManual((old) => ({ ...old, status: "unknown" }));
      return;
    }
    manualPending.current = true;
    setManual((old) => ({ ...old, status: "writing" }));
    try {
      const result = await visit.manual(
        { kind: "unread", lastPost: async () => post },
        previous,
      );
      if (inbox.isRootUnavailable(rootId)) return;
      if (result.kind === "confirmed") {
        await inbox.confirmRead(result.mark);
        return;
      }
      if (result.kind === "not-sent" && result.reason === "busy") {
        setManual(manual);
        return;
      }
      if (
        result.kind === "unknown" ||
        (result.kind === "not-sent" && result.reason === "previous-unknown")
      ) {
        setManual((old) => ({ ...old, status: "unknown" }));
      } else {
        setManual((old) => ({ ...old, status: "refused" }));
        if ("error" in result && result.error) {
          handleError(result.error, visit);
        }
      }
    } finally {
      manualPending.current = false;
    }
  }

  async function checkView(
    signal: AbortSignal,
    onRevoked: () => void,
    visibleWindow: () => VisibleWindow,
    verifyEnd: () => Promise<void> | undefined,
  ) {
    if (
      !visit ||
      (!visit.getUncertainty() && !visit.getAutoReview()) ||
      !inbox ||
      inbox.isRootUnavailable(rootId)
    )
      return;
    const attempt = visit.getUncertainty();
    let preparingRetry = false;
    try {
      const accept = inbox.beginMembershipRead();
      const answer = await visit.observe(signal);
      if (!signal.aborted && !inbox.isRootUnavailable(rootId)) {
        if (!answer) {
          inbox.observeMissingMembership(rootId);
          return;
        }
        const mark = accept(answer, true);
        if (!mark) return;
        if (
          manual?.status === "unknown" &&
          visit.getUncertainty()?.action === "auto"
        )
          setManual({ status: "checked", mark });
        setCommandMark(mark);
        if (
          attempt?.action !== "auto" ||
          attempt !== visit.getUncertainty() ||
          manualPending.current
        )
          return;
        // A later list request won the inbox race. Resolve contradictory
        // snapshots with another point read before considering a write.
        if (!sameReadPosition(mark, answer)) return true;
        if (visit.resolveAuto(attempt, mark)) {
          setObservation(mark);
          return;
        }
        const window = visibleWindow();
        if (
          attempt.recovery?.through &&
          window.atEnd &&
          !coversUnread(attempt, mark, window)
        ) {
          await verifyEnd();
          // Let the refreshed replies render before checking the viewport again.
          return (
            !signal.aborted && coversUnread(attempt, mark, visibleWindow())
          );
        }
        if (canRepeatView(attempt, mark, window)) {
          preparingRetry = true;
          await confirmView(signal, visibleWindow, undefined, attempt);
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        handleError(error, visit, onRevoked);
        // A signed refresh can supersede an unsent retry during native
        // preparation. Observe that boundary before dismissing the notice.
        const latest = inbox.currentMembership(rootId);
        const superseded =
          preparingRetry &&
          attempt?.recovery?.through &&
          visit.isCurrent() &&
          visit.getUncertainty() === attempt &&
          (!latest ||
            !sameUnreadBoundary(attempt, latest) ||
            !coversUnread(attempt, latest, visibleWindow()));
        if (superseded || temporaryHistoryFailure(error)) {
          if (attempt?.recovery)
            attempt.recovery.checkAfter = Date.now() + retryDelay(error, 0);
          return true;
        }
      }
    }
  }
  const missing = manual?.status === "checked" && !manual.mark;
  const cached = observation == null && !denied ? opening.cached : undefined;
  const mark = missing
    ? undefined
    : (manual?.mark ??
      (typeof observation === "object" ? observation : undefined) ??
      listed ??
      (!online || visit?.getAutoReview() ? cached : undefined));
  const membership = useSyncExternalStore(
    useCallback(
      (listener) => inbox?.subscribe(listener) ?? (() => {}),
      [inbox],
    ),
    () => inbox?.latestMembership(rootId),
  );
  const known = (commandMark ?? mark) && (membership ?? commandMark ?? mark);
  const action = known
    ? known.unreadReplies > 0
      ? ("read" as const)
      : ("unread" as const)
    : missing || observation === "missing"
      ? ("unread" as const)
      : undefined;
  return {
    visit,
    action,
    actionState,
    denied,
    manual,
    markFromPost,
    retryObservation:
      observation === null && !manualObserved && !denied
        ? () => setObservation(undefined)
        : undefined,
    pending: Boolean(
      inbox &&
        online &&
        !listed &&
        !manualObserved &&
        observation == null &&
        !visit?.getAutoReview() &&
        !denied,
    ),
    openingMark: mark ?? undefined,
    readThrough: mark?.lastViewedAt,
    lastReplyAt: membership?.lastReplyAt ?? mark?.lastReplyAt,
    canAutoRead:
      actionState === "ready" &&
      Boolean(mark) &&
      (!manual || (manualObserved && !visit?.preservesManualUnread())),
    lastViewedAt:
      mark && mark.unreadReplies > 0 ? mark.lastViewedAt : undefined,
    confirmView,
    checkView,
  };
}
