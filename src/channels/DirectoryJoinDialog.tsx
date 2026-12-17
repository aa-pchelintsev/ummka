import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { isMobile } from "../build-platform.ts";
import { PromptDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { LocalPending } from "../mattermost/account-membership.ts";
import type { readChannelDirectoryPage } from "../mattermost/channel-directory-page.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { availableDirectoryCopy } from "./available-directory-copy.ts";
import { ChannelFieldText } from "./ChannelFieldText.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";

export type DirectoryChannel = Awaited<
  ReturnType<typeof readChannelDirectoryPage>
>["items"][number];

export function DirectoryJoinDialog({
  account,
  channel,
  teamId,
  state,
  online,
  language,
  refresh,
  choose,
  close,
  sessionIssue,
}: {
  account: Pick<
    WorkspaceConnection,
    "changeOwnMembership" | "needsChannelJoinCheck"
  >;
  channel: DirectoryChannel;
  teamId: string;
  state: WorkspaceRead<TeamSidebar>;
  online: boolean;
  language: EntryLanguage;
  refresh: () => void;
  choose: (id: string) => void;
  close: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = availableDirectoryCopy[language];
  const id = useId(),
    dialog = useRef<HTMLDialogElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLElement>(null);
  const [phase, setPhase] = useState<
    | "confirm"
    | "sending"
    | "checking"
    | "unknown"
    | "absent"
    | "refused"
    | "notPublished"
    | "localPending"
    | "storage"
  >(() =>
    account.needsChannelJoinCheck(teamId, channel.id) ? "unknown" : "confirm",
  );
  const [reason, setReason] = useState<string | null>(null);
  const previous = useRef<WorkspaceRead<TeamSidebar> | null>(null),
    sending = useRef(false),
    confirmed = useRef(false),
    lifetime = useRef<AbortController | null>(null),
    pending = useRef<LocalPending | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const modal = dialog.current;
    modal?.showModal();
    (isMobile ? content.current : primary.current)?.focus({
      preventScroll: true,
    });
    return () => {
      controller.abort();
      modal?.close();
    };
  }, []);
  function check() {
    if (!online) {
      setPhase(confirmed.current ? "notPublished" : "unknown");
      return;
    }
    previous.current = state;
    setPhase("checking");
    refresh();
  }
  useEffect(() => {
    if (
      phase !== "checking" ||
      !previous.current ||
      previous.current === state ||
      state.status === "loading" ||
      state.status === "refreshing"
    )
      return;
    previous.current = null;
    if (state.status !== "ready" || !state.value) {
      setPhase(confirmed.current ? "notPublished" : "unknown");
      return;
    }
    if (
      state.value.data.channels.some(
        (room) =>
          room.id === channel.id && room.kind === "O" && room.deleteAt === 0,
      )
    )
      choose(channel.id);
    else setPhase(confirmed.current ? "notPublished" : "absent");
  }, [state, phase, choose, channel.id]);
  async function join() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || sending.current) return;
    const local = pending.current;
    if (
      !local &&
      (!online ||
        (phase !== "confirm" && phase !== "absent" && phase !== "storage"))
    )
      return;
    if (
      !local &&
      state.value?.data.channels.some(
        (room) =>
          room.id === channel.id && room.kind === "O" && room.deleteAt === 0,
      )
    ) {
      choose(channel.id);
      return;
    }
    if (
      !local &&
      phase !== "absent" &&
      account.needsChannelJoinCheck(teamId, channel.id)
    ) {
      check();
      return;
    }
    sending.current = true;
    setPhase("sending");
    try {
      const result = local
        ? await local.retryLocal()
        : await account.changeOwnMembership(
            { kind: "channel", id: channel.id, teamId },
            "join",
            signal,
          );
      if (signal.aborted) return;
      if (result.kind === "localPending") {
        confirmed.current = true;
        pending.current = result;
        setPhase("localPending");
        return;
      }
      pending.current = null;
      if (result.kind === "applied" || result.kind === "superseded") {
        confirmed.current = true;
        check();
        return;
      }
      if (result.kind === "unauthorized") {
        sessionIssue("unauthorized");
        return;
      }
      if (result.kind === "refused") {
        setReason(result.refusal.message);
        setPhase("refused");
        return;
      }
      setPhase("unknown");
    } catch (error) {
      if (signal.aborted) return;
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      else if (issue === "storage" && !local) setPhase("storage");
      else setPhase("unknown");
    } finally {
      sending.current = false;
    }
  }
  const busy = phase === "sending" || phase === "checking";
  return (
    <PromptDialog
      ref={dialog}
      className="window-form"
      aria-labelledby={id}
      heading={<h2 id={id}>{text.confirm}</h2>}
      close={
        <button
          type="button"
          className="window-form-close"
          aria-label={text.dismiss}
          disabled={phase === "sending"}
          onClick={close}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      }
      cancel={
        <button type="button" disabled={phase === "sending"} onClick={close}>
          {phase === "refused" ? text.close : text.cancel}
        </button>
      }
      action={
        phase === "unknown" || phase === "notPublished" ? (
          <button
            type="button"
            data-tone="primary"
            disabled={!online}
            onClick={check}
          >
            {text.read}
          </button>
        ) : phase !== "refused" ? (
          <button
            type="button"
            ref={primary}
            data-tone="primary"
            disabled={(!online && phase !== "localPending") || busy}
            onClick={() => void join()}
          >
            {phase === "localPending" ? text.finish : text.join}
          </button>
        ) : undefined
      }
      onCancel={(event) => {
        event.preventDefault();
        if (phase !== "sending") close();
      }}
    >
      <section
        ref={content}
        className="window-form-body modal-scroll"
        aria-labelledby={id}
        tabIndex={isMobile ? 0 : undefined}
      >
        <div className="directory-join-details">
          <p>{text.channel(channel.displayName)}</p>
          {[
            [text.purpose, channel.purpose],
            [text.topic, channel.header],
          ].map(
            ([label, source]) =>
              source && (
                <section key={label}>
                  <h3>{label}</h3>
                  <ChannelFieldText
                    source={source}
                    locale={language}
                    channel={channel.displayName}
                    channelId={channel.id}
                    inDialog
                  />
                </section>
              ),
          )}
          {!confirmed.current && <p>{text.before}</p>}
        </div>
        {(phase === "sending" || phase === "checking") && (
          <p role="status">
            {phase === "sending"
              ? pending.current
                ? text.finishing
                : text.pending
              : text.checking}
          </p>
        )}
        {phase === "refused" && <p role="alert">{reason || text.refused}</p>}
        {phase === "localPending" && <p role="alert">{text.device}</p>}
        {phase === "storage" && <p role="alert">{text.storage}</p>}
        {phase === "notPublished" && <p role="status">{text.awaiting}</p>}
        {phase === "unknown" && <p role="alert">{text.unknown}</p>}
        {phase === "absent" && <p role="status">{text.absent}</p>}
      </section>
    </PromptDialog>
  );
}
