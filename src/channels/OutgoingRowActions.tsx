import {
  createContext,
  type KeyboardEvent,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import "../controls/text-action.css";
import { isAndroid } from "../build-platform.ts";
import type { PendingPost } from "../mattermost/account-delivery.ts";
import type { OutgoingRow } from "./conversation-rows.ts";
import { outgoingCopy, outgoingDescription } from "./outgoing-copy.ts";
import { copyToClipboard, PostActionScope } from "./post-action-scope.ts";
import type { DraftSendContext } from "./use-draft-send.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type State = ReturnType<WorkspaceConnection["getOutgoingPostState"]>;
type Props = {
  post: PendingPost;
  state: State;
  locale: keyof typeof outgoingCopy;
  dismiss: WorkspaceConnection["dismissPendingPost"];
  resend: WorkspaceConnection["resendPost"];
  refresh: () => void;
  accepted?: DraftSendContext["acceptedReply"];
  sessionIssue: (issue: "session" | "unauthorized") => void;
};

export const OutgoingRecoveryActions = createContext<Omit<
  Props,
  "post" | "state" | "locale"
> | null>(null);

export function OutgoingRecovery({
  post,
  locale,
}: {
  post: OutgoingRow;
  locale: Props["locale"];
}) {
  const actions = useContext(OutgoingRecoveryActions);
  if (!actions) return null;
  const { state } = post;
  const description = outgoingDescription(state, locale);
  return (
    <>
      {description && (
        <p className="timeline-delivery">
          <strong>{description.title}</strong>
          {description.detail && <> {description.detail}</>}
        </p>
      )}
      <OutgoingRowActions
        key={JSON.stringify([post.attempt, state.actions.retry !== undefined])}
        post={post}
        state={state}
        locale={locale}
        {...actions}
      />
    </>
  );
}

function OutgoingRowActions({
  post,
  state,
  locale,
  dismiss,
  resend,
  refresh,
  accepted,
  sessionIssue,
}: Props) {
  const scope = useContext(PostActionScope);
  const allowed = scope?.allowed ?? !isAndroid;
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const focusNext = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const warningId = useId();
  const copy = outgoingCopy[locale];
  useLayoutEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    (asking ? confirmButton : retryButton).current?.focus({
      preventScroll: true,
    });
  }, [asking]);

  function ask(value: boolean) {
    if (active.current) return;
    focusNext.current = true;
    setAsking(value);
  }

  async function repeat(button: HTMLButtonElement) {
    if (active.current || !state.actions.retry) return;
    active.current = true;
    setBusy(true);
    const pane = button.closest<HTMLElement>(".timeline-scroll");
    button.closest("article")?.focus({ preventScroll: true });
    setAsking(false);
    try {
      const result = await resend(
        { pendingId: post.pendingId, attempt: post.attempt },
        { kind: "despiteUnknownDelivery" },
      );
      // Consume the completion even if the original timeline has since unmounted.
      const outcome =
        result.kind === "sending" ? await result.completion : null;
      if (!pane?.isConnected) return;
      refresh();
      if (outcome?.kind === "accepted" && outcome.post.id)
        accepted?.(outcome.post.id, post.pendingId);
      if (outcome?.kind === "unauthorized") sessionIssue("unauthorized");
      else if (result.kind === "unavailable")
        scope?.notify(pane, copy.changed, "error");
      else if (result.kind === "offline")
        scope?.notify(pane, copy.offline, "error");
    } catch (error) {
      if (!pane?.isConnected) return;
      refresh();
      const reason = workspaceFailure(error, "storage");
      if (reason === "session" || reason === "unauthorized")
        sessionIssue(reason);
      else scope?.notify(pane, copy.resendFailed, "error");
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  function cancelOnEscape(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    ask(false);
  }

  if (asking && state.actions.retry !== undefined)
    return (
      <>
        <p
          id={warningId}
          className="timeline-delivery timeline-delivery-warning"
        >
          {copy.duplicateRisk}
        </p>
        <div className="timeline-local-actions">
          <button
            className="text-action"
            ref={confirmButton}
            onKeyDown={cancelOnEscape}
            type="button"
            aria-describedby={warningId}
            aria-disabled={!state.actions.retry || busy}
            onClick={(e) => void repeat(e.currentTarget)}
          >
            {copy.sendAnyway}
          </button>
          <button
            className="text-action"
            type="button"
            onKeyDown={cancelOnEscape}
            onClick={() => ask(false)}
          >
            {copy.cancel}
          </button>
        </div>
      </>
    );
  if (
    !(state.actions.copy && allowed) &&
    !state.actions.dismiss &&
    state.actions.retry === undefined
  )
    return null;

  async function act(button: HTMLButtonElement, action: "copy" | "dismiss") {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    const pane = button.closest<HTMLElement>(".timeline-scroll");
    const hadFocus = document.activeElement === button;
    const isCurrent = () =>
      scope ? scope.isCurrent(button) : button.isConnected;
    try {
      if (action === "copy") {
        const copied = await copyToClipboard(
          post.message,
          scope?.copyGuard(button) ?? isCurrent,
        );
        if (copied && isCurrent())
          scope?.notify(button, copy.copied, "success");
      } else {
        const removed = await dismiss({
          pendingId: post.pendingId,
          attempt: post.attempt,
        });
        if (!pane?.isConnected) return;
        refresh();
        const refused =
          state.kind === "refused" ||
          (state.kind === "previousLogin" && state.outcome.kind === "refused");
        scope?.notify(
          pane,
          removed
            ? refused
              ? copy.removed
              : copy.removedLocally
            : copy.changed,
          removed ? "success" : "error",
        );
        if (
          hadFocus &&
          (document.activeElement === button ||
            document.activeElement === document.body)
        )
          pane.focus({ preventScroll: true });
      }
    } catch (error) {
      if (action === "copy" ? !isCurrent() : !pane?.isConnected) return;
      const failure = workspaceFailure(error, "storage");
      if (
        action === "dismiss" &&
        (failure === "session" || failure === "unauthorized")
      )
        sessionIssue(failure);
      else
        scope?.notify(
          button,
          action === "copy" ? copy.copyFailed : copy.removeFailed,
          "error",
        );
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="timeline-local-actions">
      {state.actions.retry !== undefined && (
        <button
          className="text-action"
          ref={retryButton}
          type="button"
          aria-disabled={!state.actions.retry || busy}
          onClick={() => {
            if (state.actions.retry) ask(true);
          }}
        >
          {copy.sendAgain}
        </button>
      )}
      {state.actions.copy && allowed && (
        <button
          className="text-action"
          type="button"
          aria-disabled={busy}
          onClick={(e) => void act(e.currentTarget, "copy")}
        >
          {copy.copyText}
        </button>
      )}
      {state.actions.dismiss && (
        <button
          className="text-action"
          type="button"
          aria-disabled={busy}
          onClick={(e) => void act(e.currentTarget, "dismiss")}
        >
          {copy.remove}
        </button>
      )}
    </div>
  );
}
