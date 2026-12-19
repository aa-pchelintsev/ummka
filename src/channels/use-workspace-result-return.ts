import {
  type FocusEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { MessageNavigation } from "../entry/use-message-navigation.tsx";
import { searchResultPatterns } from "./search-result-text.ts";
import type { TimelinePlace } from "./timeline-viewport.ts";
import type { useWorkspaceCollections } from "./use-workspace-collections.ts";
import type { useWorkspaceSearch } from "./use-workspace-search.tsx";
import { workspaceFeedbackDuration } from "./WorkspaceFeedback.tsx";

function visibleResult(host: RefObject<HTMLElement | null>, id?: string) {
  if (!id) return;
  const posts = host.current?.querySelectorAll<HTMLElement>(
    `[data-post-id="${CSS.escape(id)}"]`,
  );
  return posts && Array.from(posts).find((row) => row.getClientRects().length);
}

export function useSavedRevocationFocus(
  host: RefObject<HTMLElement | null>,
  position: MessageNavigation["position"],
) {
  const savedRevoked = position?.savedRevoked;
  const focusRequest =
    position?.request.kind === "focus" ? position.request : undefined;
  const revocationFocused = useRef<typeof savedRevoked>(undefined);
  useLayoutEffect(() => {
    if (
      !savedRevoked?.focusPost ||
      revocationFocused.current === savedRevoked ||
      !focusRequest
    )
      return;
    const post = visibleResult(host, focusRequest.post.id);
    if (!post) return;
    revocationFocused.current = savedRevoked;
    post.focus({ preventScroll: true });
  });
}

export function useWorkspaceResultReturn({
  workspace,
  position,
  host,
  search,
  collections,
  feedbackDeferred,
  discardInfo,
  onHandoff,
}: {
  workspace: TeamWorkspace;
  position: MessageNavigation["position"];
  host: RefObject<HTMLElement | null>;
  search: ReturnType<typeof useWorkspaceSearch>;
  collections: ReturnType<typeof useWorkspaceCollections>;
  feedbackDeferred: boolean;
  discardInfo: () => void;
  onHandoff: (channelId: string | null, reading: TimelinePlace | null) => void;
}) {
  const {
    team,
    connection,
    messages: { browser },
  } = workspace;
  const resultRevocation = browser.revocation;
  const focusRequest =
    position?.request.kind === "focus" ? position.request : undefined;
  const savedSource = position?.saved;
  const traversalSource = browser.source;
  const traversal =
    position && !position.system && !savedSource ? browser.position : null;
  const traversedRow = traversal?.rowId;
  const traversedFile = position?.resultFile;
  const traversedPost = focusRequest?.post.id;
  const traversedMatches =
    traversedRow &&
    traversalSource?.kind === "search" &&
    traversalSource.tab === "posts"
      ? traversalSource.model.getSnapshot().posts.matches?.[traversedRow]
      : undefined;
  const searchHighlight = useMemo(() => {
    if (
      traversalSource?.kind !== "search" ||
      !traversedPost ||
      !traversedRow ||
      traversedRow !==
        (traversalSource.tab === "files" ? traversedFile : traversedPost)
    )
      return null;
    const pattern = searchResultPatterns(traversalSource.query.terms).post(
      traversedMatches,
    );
    return pattern ? { pattern, postId: traversedPost } : null;
  }, [
    traversalSource,
    traversedRow,
    traversedFile,
    traversedPost,
    traversedMatches,
  ]);
  const focusRevokedResult = useEffectEvent(() =>
    visibleResult(host, traversedPost)?.focus({ preventScroll: true }),
  );
  useEffect(() => {
    if (!resultRevocation || feedbackDeferred) return;
    const timer = window.setTimeout(
      browser.dismissRevocation,
      workspaceFeedbackDuration,
    );
    return () => window.clearTimeout(timer);
  }, [resultRevocation, browser.dismissRevocation, feedbackDeferred]);
  useLayoutEffect(() => {
    if (resultRevocation?.focus) focusRevokedResult();
  }, [resultRevocation]);
  function returnToResults(control?: HTMLButtonElement) {
    const back =
      control ??
      host.current?.querySelector<HTMLButtonElement>(
        ".result-traversal .collection-step-back",
      );
    if (browser.attempt && !browser.attempt.failure) browser.cancelPending();
    else if (back) void browser.back(back);
  }
  const returnedStepControl = useRef<number>(0);
  function retainResultControl(event: FocusEvent) {
    const request = focusRequest;
    const arrow = position?.resultArrow;
    const post = event.target;
    if (
      !request ||
      !arrow ||
      returnedStepControl.current === request.requestId ||
      !(post instanceof HTMLElement) ||
      post.dataset.postId !== request.post.id ||
      !post.hasAttribute("data-navigation-target")
    )
      return;
    returnedStepControl.current = request.requestId;
    requestAnimationFrame(() => {
      if (document.activeElement !== post || !post.isConnected) return;
      const bar = host.current?.querySelector(".result-traversal");
      const target = bar?.querySelector<HTMLButtonElement>(
        `[data-result-action="${arrow}"]:enabled:not([aria-disabled="true"])`,
      );
      (
        target ??
        bar?.querySelector<HTMLButtonElement>(
          '[data-result-action]:enabled:not([aria-disabled="true"]):not([data-result-action="end"])',
        )
      )?.focus({ preventScroll: true });
    });
  }
  useLayoutEffect(() => {
    const ticket = browser.handoff;
    if (!ticket || ticket.teamId !== team.id || ticket.rid !== connection.rid)
      return;
    const { source, initial, rowId, scroll, channelId, index } = ticket;
    if (source.kind === "search" && source.policy !== search.policyKey) {
      browser.revoke();
      return;
    }
    if (!browser.accept(ticket)) return;
    if (source.kind === "search")
      search.restoreSource(source, {
        id: rowId,
        scroll,
        reveal: initial !== rowId,
        index,
      });
    else collections.restoreRow(rowId, index);
    onHandoff(channelId, source.reading);
  });
  useLayoutEffect(() => {
    if (
      traversalSource?.kind === "search" &&
      traversalSource.policy !== search.policyKey
    )
      browser.revoke();
  }, [traversalSource, search.policyKey, browser.revoke]);

  function returnToSaved() {
    const control = host.current?.querySelector<HTMLElement>(
      "[data-cross-team] .collection-step-back",
    );
    void workspace.messages.returnToSaved(control ?? null);
  }

  function exitFocusTarget(control: HTMLButtonElement) {
    return (
      visibleResult(host, traversedPost) ??
      control
        .closest(".channels-conversation, .channels-thread")
        ?.querySelector<HTMLElement>(
          ":is(.channels-pane-head, .context-panel-header) :is(h1, h2)",
        )
    );
  }

  function endCollection(control: HTMLButtonElement) {
    const target = exitFocusTarget(control);
    collections.close(false);
    if (savedSource) workspace.messages.endSaved();
    target?.focus({ preventScroll: true });
  }

  function endTraversal(control: HTMLButtonElement) {
    const target = exitFocusTarget(control);
    browser.stop();
    if (browser.source?.kind === "search") search.leaveResults();
    else {
      collections.close(false);
      discardInfo();
    }
    target?.focus({ preventScroll: true });
  }

  return {
    traversalSource,
    traversal,
    searchHighlight,
    returnToResults,
    returnToSaved,
    endCollection,
    endTraversal,
    retainResultControl,
  };
}
