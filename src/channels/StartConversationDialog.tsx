import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useDialogViewport, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type ChannelProfile,
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { initials } from "./profile-initials.ts";
import { startConversationCopy } from "./start-conversation-copy.ts";
import { useConversationRecipientPages } from "./use-conversation-recipient-pages.ts";
import { useRecipientConversationOpening } from "./use-recipient-conversation-opening.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";
import "./start-conversation.css";

type Room = TeamSidebar["data"]["channels"][number];
type Roster =
  | { kind: "loading" | "retrying" | "incomplete" | "denied" }
  | { kind: "ready"; profiles: ChannelProfile[] };
export function StartConversationDialog({
  account,
  origin,
  teamId,
  userId,
  language,
  format,
  online,
  directory,
  refresh,
  choose,
  dismiss,
  sessionIssue,
}: {
  account: Pick<
    WorkspaceConnection,
    "readConversationRecipients" | "openRecipientConversation"
  >;
  origin?: {
    id: string;
    read: WorkspaceConnection["readPrivateConversationRoster"];
  };
  teamId: string;
  userId: string;
  language: EntryLanguage;
  format: NameFormat;
  online: boolean;
  directory: WorkspaceRead<TeamSidebar>;
  refresh: () => void;
  choose: (room: Room) => void;
  dismiss: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = startConversationCopy[language];
  const title = useId();
  const description = useId();
  const statusId = useId();
  const rosterStatusId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const retryRoster = useRef<HTMLButtonElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  const [rawTerm, setRawTerm] = useState("");
  const [selected, setSelected] = useState(
    () => new Map<string, ChannelProfile>(),
  );
  const [pinned, setPinned] = useState<string[]>([]);
  const [roster, setRoster] = useState<Roster>({ kind: "loading" });
  const [rosterAttempt, setRosterAttempt] = useState(0);
  const recipient = useRecipientConversationOpening({
    account,
    userId,
    directory,
    refresh,
    choose: close,
    sessionIssue,
    language,
    regroup: Boolean(origin),
  });
  const { opening, stop } = recipient;
  const rosterReady = !origin || roster.kind === "ready";
  const rosterDenied = Boolean(origin && roster.kind === "denied");
  const rosterStatus = rosterReady
    ? null
    : rosterDenied
      ? "denied"
      : online
        ? roster.kind
        : "offline";
  const sameGroup =
    roster.kind === "ready" &&
    roster.profiles.length === selected.size &&
    roster.profiles.every(({ id }) => selected.has(id));
  const pages = useConversationRecipientPages(
    account,
    teamId,
    online && rosterReady,
    sessionIssue,
  );
  const { state, page } = pages;
  const blocked =
    !rosterReady ||
    opening.kind !== "pick" ||
    state.status === "offline" ||
    state.status === "denied";
  const busy = opening.kind === "creating" || opening.kind === "checking";
  const canSubmit =
    online &&
    rosterReady &&
    state.status !== "denied" &&
    (selected.size > 0 || sameGroup) &&
    !busy;
  const { id: originId, read: readRoster } = origin ?? {};
  const onSessionIssue = useEffectEvent(sessionIssue);
  const focusSearch = useEffectEvent(() => {
    const target =
      origin && window.matchMedia("(max-width: 740px)").matches
        ? scroll.current
        : field.current;
    target?.focus({ preventScroll: true });
  });

  useEffect(() => {
    if (!readRoster || !originId || !online || rosterReady || rosterDenied)
      return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = () => !signal.aborted && !closed.current;
    setRoster({ kind: rosterAttempt ? "retrying" : "loading" });
    void readRoster(originId, signal).then(
      (result) => {
        if (!current()) return;
        if (result.kind !== "G") {
          setRoster({ kind: "incomplete" });
          return;
        }
        setSelected(
          new Map(result.profiles.map((person) => [person.id, person])),
        );
        setRoster({ kind: "ready", profiles: result.profiles });
      },
      (error: unknown) => {
        if (!current()) return;
        const issue = workspaceFailure(error, "network");
        if (issue === "session" || issue === "unauthorized")
          onSessionIssue(issue);
        setRoster({
          kind:
            issue === "network" || issue === "storage"
              ? "incomplete"
              : "denied",
        });
      },
    );
    return () => controller.abort();
  }, [readRoster, originId, online, rosterAttempt, rosterReady, rosterDenied]);

  useDialogViewport(dialog);
  useLayoutEffect(() => {
    const modal = dialog.current;
    closed.current = false;
    modal?.showModal();
    focusSearch();
    return () => {
      closed.current = true;
      modal?.close();
    };
  }, []);

  useLayoutEffect(() => {
    if (!originId) return;
    if (rosterDenied) primary.current?.focus({ preventScroll: true });
    else if (rosterStatus === "incomplete")
      retryRoster.current?.focus({ preventScroll: true });
    else if (rosterReady) focusSearch();
  }, [originId, rosterDenied, rosterStatus, rosterReady]);

  useLayoutEffect(() => {
    if (!state.focus || blocked) return;
    if (state.focus === "retry") retry.current?.focus();
    else if (state.focus === "search") focusSearch();
    else
      scroll.current
        ?.querySelector<HTMLInputElement>(`[data-recipient="${state.focus}"]`)
        ?.focus();
  }, [state, blocked]);

  function close(room?: Room) {
    if (closed.current) return;
    closed.current = true;
    stop();
    dialog.current?.close();
    if (room) choose(room);
    else dismiss();
  }
  function allowed(id: string, selection = selected) {
    return (
      !blocked &&
      (!origin || id !== userId) &&
      (selection.has(id) ||
        (id === userId
          ? selection.size === 0
          : !selection.has(userId) && selection.size < 7))
    );
  }
  function toggle(person: ChannelProfile) {
    if (!allowed(person.id)) return;
    recipient.reset();
    setSelected((selection) => {
      if (!allowed(person.id, selection)) return selection;
      const next = new Map(selection);
      if (!next.delete(person.id)) next.set(person.id, person);
      return next;
    });
  }
  function open() {
    if (closed.current || (!canSubmit && !rosterDenied)) return;
    if (rosterDenied || sameGroup) {
      close();
      return;
    }
    void recipient.open(Array.from(selected.keys()));
  }

  const people = new Map<string, ChannelProfile>();
  if (
    rosterReady &&
    state.status !== "denied" &&
    (state.status !== "offline" || origin)
  )
    for (const id of origin ? selected.keys() : pinned) {
      const person = selected.get(id);
      if (person) people.set(id, person);
    }
  if (rosterReady)
    for (const person of state.profiles)
      if (!origin || person.id !== userId) people.set(person.id, person);
  const note = rosterStatus
    ? rosterStatus === "loading" || rosterStatus === "retrying"
      ? text.regroup.selectionLoading
      : ""
    : sameGroup
      ? text.regroup.same
      : selectionNotice(
          opening,
          selected.size,
          selected.has(userId),
          text,
          origin ? text.regroup.empty : text.noSelection,
        );
  const notice = readNotice(
    state.status,
    page,
    rawTerm.trim(),
    people.size,
    state.nextPage,
    text,
  );
  const pageAction =
    state.status === "failed" ||
    (state.status === "ready" && state.nextPage !== null);
  const retryingRoster = rosterStatus === "retrying";
  const rosterMessage =
    rosterStatus === "denied"
      ? text.regroup.denied
      : rosterStatus === "offline"
        ? text.offline
        : rosterStatus === "loading"
          ? text.regroup.loading
          : text.regroup.incomplete;
  const primaryDescription = rosterDenied
    ? undefined
    : rosterStatus && !note
      ? rosterStatusId
      : statusId;
  return (
    <WindowDialog
      presentation="screen"
      ref={dialog}
      className="modal-layout recipient-picker window-dialog--navigation-insets"
      aria-labelledby={title}
      aria-describedby={origin ? description : undefined}
      data-group-picker={origin ? true : undefined}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="recipient-picker__header">
        <button
          type="button"
          className="recipient-picker__back channels-icon-action"
          aria-label={text.back}
          hidden={rosterDenied}
          onClick={() => close()}
        >
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m13 6-6 6 6 6M7 12h13" />
          </svg>
        </button>
        {origin ? (
          <div className="recipient-picker__heading">
            <h2 id={title}>{text.regroup.title}</h2>
            <p id={description}>{text.regroup.note}</p>
          </div>
        ) : (
          <h2 id={title}>{text.title}</h2>
        )}
        <button
          type="button"
          className="recipient-picker__close channels-icon-action"
          aria-label={text.close}
          hidden={rosterDenied}
          onClick={() => close()}
        >
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
          >
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      {!rosterDenied && (
        <label className="recipient-picker__search">
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
          >
            <circle cx="10" cy="10" r="6.5" />
            <path d="m15 15 6 6" />
          </svg>
          <input
            ref={field}
            type="search"
            aria-label={text.field}
            placeholder={text.placeholder}
            readOnly={blocked}
            aria-disabled={blocked || undefined}
            value={rawTerm}
            onChange={(event) => {
              if (blocked) return;
              const raw = event.currentTarget.value;
              const term = raw.trim().replace(/^@/u, "").trim();
              setRawTerm(raw);
              if (pages.term === term) return;
              if (!origin) {
                if (term) setPinned([]);
                else if (pages.term) setPinned(Array.from(selected.keys()));
              }
              if (scroll.current) scroll.current.scrollTop = 0;
              pages.search(term);
            }}
          />
        </label>
      )}
      <section
        className="modal-scroll recipient-picker__results"
        ref={scroll}
        aria-label={text.recipients}
        tabIndex={-1}
      >
        <ul className="recipient-picker__rows">
          {Array.from(people.values(), (person) => {
            const self = person.id === userId;
            const name = teammateName(person, format);
            const available = allowed(person.id);
            return (
              <li key={person.id}>
                <label className="recipient-picker__row">
                  <input
                    type="checkbox"
                    data-recipient={person.id}
                    checked={selected.has(person.id)}
                    aria-label={self ? `${name} ${text.you}` : name}
                    aria-disabled={!available || undefined}
                    aria-describedby={[
                      !available && statusId,
                      `${statusId}-${person.id}`,
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onClick={(event) => {
                      if (!available) event.preventDefault();
                    }}
                    onChange={() => toggle(person)}
                  />
                  <span className="recipient-picker__avatar" aria-hidden="true">
                    <ProfileAvatar profile={person}>
                      {Array.from(initials(name))[0]}
                    </ProfileAvatar>
                  </span>
                  <span className="recipient-picker__person">
                    <CustomStatusName
                      person={person}
                      language={language}
                      descriptionId={`${statusId}-${person.id}`}
                    >
                      {name}
                      {self ? ` ${text.you}` : ""}
                    </CustomStatusName>
                    <small>
                      {self && selected.size && !selected.has(userId)
                        ? text.onlySelf
                        : `@${person.remoteUsername || person.username}`}
                    </small>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        {rosterStatus ? (
          <div className="recipient-picker__page recipient-picker__roster panel-state">
            <div id={rosterStatusId} role="status">
              <p>{rosterMessage}</p>
              {rosterStatus === "offline" && (
                <small>{text.regroup.offlineHint}</small>
              )}
            </div>
            {(rosterStatus === "incomplete" || retryingRoster) && (
              <PanelRetry
                ref={retryRoster}
                aria-disabled={retryingRoster || undefined}
                aria-busy={retryingRoster || undefined}
                onClick={() => {
                  if (!retryingRoster)
                    setRosterAttempt((attempt) => attempt + 1);
                }}
              >
                {retryingRoster ? text.regroup.retrying : text.retry}
              </PanelRetry>
            )}
          </div>
        ) : (
          (notice || pageAction) && (
            <div className="recipient-picker__page panel-state">
              {notice && <PanelState {...notice} />}
              {pageAction && (
                <PanelRetry
                  ref={retry}
                  aria-disabled={blocked || undefined}
                  onClick={(event) => {
                    if (blocked) return;
                    if (state.status !== "failed") {
                      const touch =
                        (Boolean(origin) || event.detail > 0) &&
                        window.matchMedia("(max-width: 740px)").matches;
                      (touch ? scroll.current : field.current)?.focus({
                        preventScroll: true,
                      });
                    }
                    pages.next();
                  }}
                >
                  {state.status === "failed" ? text.retry : text.more}
                </PanelRetry>
              )}
            </div>
          )
        )}
      </section>
      <span className="recipient-picker__announcement" role="status">
        {state.added ? text.added(state.added) : ""}
      </span>
      <footer className="recipient-picker__footer">
        <span
          id={statusId}
          hidden={!note}
          role={
            opening.kind === "missing" ||
            (opening.kind === "pick" && opening.problem)
              ? "alert"
              : "status"
          }
        >
          {note}
        </span>
        <button
          type="button"
          ref={primary}
          className="recipient-picker__primary"
          aria-disabled={!canSubmit && !rosterDenied}
          aria-busy={busy}
          aria-describedby={primaryDescription}
          onClick={() => void open()}
        >
          {rosterDenied
            ? text.close
            : sameGroup
              ? text.regroup.back
              : opening.kind === "missing"
                ? text.reopen
                : text.open}
        </button>
      </footer>
    </WindowDialog>
  );
}

type Copy = (typeof startConversationCopy)[EntryLanguage];
function selectionNotice(
  opening: ReturnType<typeof useRecipientConversationOpening>["opening"],
  count: number,
  self: boolean,
  text: Copy,
  empty: string,
) {
  switch (opening.kind) {
    case "creating":
      return text.creating;
    case "checking":
      return text.adding;
    case "missing":
      return text.refreshFailed;
    case "pick": {
      if (opening.problem) return opening.problem;
      if (self) return text.self;
      if (!count) return empty;
      if (count === 1) return text.direct;
      return count === 7 ? text.limit : text.group(count);
    }
  }
}

function readNotice(
  status: ReturnType<typeof useConversationRecipientPages>["state"]["status"],
  page: number,
  term: string,
  count: number,
  nextPage: number | null,
  text: Copy,
): Parameters<typeof PanelState>[0] | null {
  switch (status) {
    case "checking":
      return { variant: "pending", message: text.checking, role: "status" };
    case "loading":
      return {
        variant: "pending",
        message: page > 0 ? text.loadingMore : text.loading,
        role: "status",
      };
    case "offline":
      return {
        variant: "offline",
        title: text.offline,
        message: text.offlineHint,
        role: "status",
      };
    case "denied":
      return { variant: "error", title: text.denied, role: "alert" };
    case "failed":
      return {
        variant: "error",
        title: page > 0 ? undefined : text.loadFailed,
        message: page > 0 ? text.pageFailed : text.loadHint,
        role: "alert",
      };
    case "ready":
      return count || nextPage !== null
        ? null
        : {
            variant: "empty",
            title: term ? text.noMatch(term) : text.empty,
            message: term ? text.emptyHint : undefined,
            role: "status",
          };
  }
}
