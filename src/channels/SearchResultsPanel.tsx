import {
  type MouseEventHandler,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { animateAndroidScreen } from "../appearance/android-screen-motion.ts";
import { isAndroid, usesMacOSOverlay } from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type { JoinedTeam } from "../mattermost/joined-teams.ts";
import { useCollectionRefreshVisibility } from "./CollectionReadNotice.tsx";
import { PaneActionIcon } from "./PaneActionIcon.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import type { SearchAccount } from "./SearchDialog.tsx";
import { SearchFileResult, SearchPostResult } from "./SearchResultRow.tsx";
import { SearchScopeNote, SearchScopeSelect } from "./SearchScopeSelect.tsx";
import { type SearchCondition, searchConditions } from "./search-conditions.ts";
import { searchCopy } from "./search-copy.ts";
import { fullScreenSearch, SearchDrawerScreen } from "./search-layout.ts";
import { searchResultPatterns } from "./search-result-text.ts";
import type { openSearchResults } from "./search-results-session.ts";

export type SearchSession = ReturnType<typeof openSearchResults>;
export type SearchKind = "posts" | "files";
export type SearchPanelFocus =
  | { kind: "filter"; index: number }
  | { kind: "scope" };

// Traversal indexes message links; opening or folding on a filename indexes all files.
function placeSelector(id: string) {
  return id.endsWith(":name") ? "[data-search-place]" : "[data-search-result]";
}

function focusableResult(button: HTMLButtonElement | null | undefined) {
  if (!button?.disabled) return button;
  return button
    .closest(".search-result-row")
    ?.querySelector<HTMLButtonElement>(
      'button:enabled:not([aria-disabled="true"])',
    );
}

const subscribeNothing = () => () => {};
const noResults = () => null;

function conditionLabel(
  condition: SearchCondition,
  language: EntryLanguage,
  name: (kind: "channel" | "author", value: string) => string | undefined,
) {
  const text = searchCopy[language].filter;
  const key = condition.key === "channel" ? "in" : condition.key;
  let value = condition.value;
  if (key === "in") {
    value = value.replace(/^[#~]/, "");
    return text.in(
      "# " + (name("channel", value) ?? value),
      condition.excluded,
    );
  } else if (key === "from") {
    value = value.replace(/^@/, "");
    return text.from(name("author", value) ?? "@" + value, condition.excluded);
  } else if (key === "ext" && !value.startsWith(".")) {
    value = "." + value;
  }
  const label = text[key](value);
  return condition.excluded ? text.exclude(label) : label;
}

export function SearchResultsPanel({
  session,
  terms,
  kind,
  pending,
  issue,
  retry,
  removed,
  focus,
  scope,
  scopeUnavailable,
  team,
  teams,
  changeScope,
  removeCondition,
  conditionName,
  filesAllowed,
  online,
  language,
  edit,
  editButton,
  heading,
  dismiss,
  channelName,
  readFile,
  cancelOpening,
  authorName,
  authorProfile,
  activate,
  restore,
  fold,
  place,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  fold: () => void;
  place: RefObject<
    | (() => {
        id: string;
        index: number;
        scroll: number;
        reveal: boolean;
      } | null)
    | null
  >;
  session: SearchSession | null;
  terms: string;
  kind: SearchKind;
  pending: boolean;
  issue: string | null;
  retry: () => void;
  removed: readonly string[];
  focus?: SearchPanelFocus;
  scope: JoinedTeam | null;
  scopeUnavailable: boolean;
  team: JoinedTeam;
  teams?: readonly JoinedTeam[];
  changeScope: (value: JoinedTeam | null) => void;
  removeCondition: (condition: SearchCondition, index: number) => void;
  conditionName: (
    kind: "channel" | "author",
    value: string,
  ) => string | undefined;
  filesAllowed: boolean;
  online: boolean;
  language: EntryLanguage;
  editButton: RefObject<HTMLButtonElement | null>;
  edit: MouseEventHandler<HTMLButtonElement>;
  dismiss: () => void;
  cancelOpening: () => void;
  readFile: SearchAccount["readChannelFile"];
  channelName: (id: string) => string | undefined;
  authorName: (id: string) => string | undefined;
  authorProfile?: (id: string) => ProfileAvatarIdentity | undefined;
  activate: (
    source: { kind: "post" | "file"; id: string },
    button: HTMLButtonElement,
    scroll: number,
  ) => void;
  restore: {
    id: string;
    scroll: number;
    reveal: boolean;
    index: number;
  } | null;
}) {
  const state = useSyncExternalStore(
    session?.subscribe ?? subscribeNothing,
    session?.getSnapshot ?? noResults,
  );
  const selected = state?.selected ?? kind;
  const tab = state?.[selected];
  const screen = useContext(SearchDrawerScreen);
  const text = searchCopy[language];
  const timeZone = session?.timeZone;
  const dateOffset = session?.dateOffsetSeconds;
  const formatDate = useMemo(() => {
    // Mattermost evaluates dates using one offset for the entire query.
    const format = new Intl.DateTimeFormat(language, {
      day: "numeric",
      month: "short",
      timeZone: dateOffset === undefined ? timeZone : "UTC",
    });
    const offsetMs = (dateOffset ?? 0) * 1000;
    return (at: Date) => format.format(at.getTime() + offsetMs);
  }, [dateOffset, language, timeZone]);
  const id = useId();
  const controls = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const retryControl = useRef<HTMLButtonElement>(null);
  const tabAction = useRef<HTMLButtonElement>(null);
  const waitingNotice = useRef<HTMLDivElement>(null);
  const waitingFocus = useRef<{ kind: SearchKind; rowCount: number } | null>(
    null,
  );
  useLayoutEffect(() => {
    const pane = heading.current?.closest("aside");
    if (pane && isAndroid && fullScreenSearch())
      return animateAndroidScreen(
        pane,
        opening.current.restore ? "back" : "forward",
      );
  }, [heading]);
  const lastRow = useRef("");
  function rememberRow(event: { target: EventTarget | null }) {
    const row =
      event.target instanceof Element &&
      event.target.closest<HTMLElement>(
        "[data-search-result], [data-search-place]",
      );
    if (row)
      lastRow.current =
        row.dataset.searchPlace ?? row.dataset.searchResult ?? "";
  }
  const dragRegion = (screen && usesMacOSOverlay) || undefined;
  useLayoutEffect(() => {
    place.current = () => {
      const pane = list.current;
      if (!pane) return null;
      const rows = Array.from(
        pane.querySelectorAll<HTMLElement>(placeSelector(lastRow.current)),
      );
      const index = rows.findIndex(
        (row) =>
          (row.dataset.searchPlace ?? row.dataset.searchResult) ===
          lastRow.current,
      );
      return {
        id: lastRow.current,
        index,
        scroll: pane.scrollTop,
        reveal: false,
      };
    };
    return () => {
      place.current = null;
    };
  }, [place]);
  const [retrying, setRetrying] = useState(false);
  const opening = useRef({ restore, focus });
  const status =
    tab?.error instanceof ResponseError ? tab.error.response.status : null;
  const denied = status === 401 || status === 403 || status === 404;
  const loading = !scopeUnavailable && (pending || tab?.status === "loading");
  const hasRows = !denied && Boolean(tab?.items.length);
  const failed = tab?.status === "error";
  const empty = tab?.status === "ready" && !hasRows;
  const scopeName = scope ? scope.displayName || scope.name : null;
  const failedIn = text.failedIn(scopeName);
  const showRefresh = useCollectionRefreshVisibility(loading && hasRows);
  const canContinue = hasRows && online && !tab?.isEnd;
  useEffect(() => {
    const { restore: destination, focus: target } = opening.current;
    const pane = list.current;
    const options =
      destination &&
      pane?.querySelectorAll<HTMLButtonElement>(placeSelector(destination.id));
    const exact =
      destination &&
      Array.from(options ?? []).find(
        (row) =>
          (row.dataset.searchPlace ?? row.dataset.searchResult) ===
          destination.id,
      );
    const row = focusableResult(
      exact ??
        (destination && destination.index >= 0
          ? options?.item(Math.min(destination.index, options.length - 1))
          : null),
    );
    if (pane && destination) pane.scrollTop = destination.scroll;
    if (pane && destination && row) {
      row.focus({ preventScroll: true });
      if (destination.reveal || !exact) {
        const rowBounds = row.getBoundingClientRect();
        const area = pane.getBoundingClientRect();
        pane.scrollTop +=
          rowBounds.top < area.top
            ? rowBounds.top - area.top
            : Math.max(0, rowBounds.bottom - area.bottom);
      }
    } else if (!destination && target) {
      const chips =
        controls.current?.querySelectorAll<HTMLButtonElement>(
          ".search-condition",
        );
      const next =
        target.kind === "scope"
          ? controls.current?.querySelector<HTMLButtonElement>(
              ".search-scope .window-select__trigger",
            )
          : chips?.[Math.min(target.index, chips.length - 1)];
      (next ?? editButton.current)?.focus({ preventScroll: true });
    } else {
      heading.current?.focus({ preventScroll: true });
    }
  }, [editButton, heading]);
  useLayoutEffect(() => {
    if (!retrying || pending) return;
    if (!issue && document.activeElement === retryControl.current)
      editButton.current?.focus({ preventScroll: true });
    setRetrying(false);
  }, [issue, pending, retrying, editButton]);
  useLayoutEffect(() => {
    const waiting = waitingFocus.current;
    if (!waiting) return;
    if (waiting.kind !== selected) {
      waitingFocus.current = null;
      return;
    }
    const active = document.activeElement;
    if (loading) {
      if (active === document.body) waitingNotice.current?.focus();
      return;
    }
    waitingFocus.current = null;
    if (active !== document.body && active !== waitingNotice.current) return;
    const matches = list.current?.querySelectorAll<HTMLButtonElement>(
      ".search-open-result > button, .search-file-open",
    );
    const result =
      matches?.item(waiting.rowCount) ?? matches?.item(matches.length - 1);
    (
      tabAction.current ??
      focusableResult(result) ??
      editButton.current
    )?.focus();
  }, [loading, selected, editButton]);
  function requestTab(action: "more" | "retry") {
    if (!session || loading) return;
    if (document.activeElement === tabAction.current)
      waitingFocus.current = {
        kind: selected,
        rowCount:
          list.current?.querySelectorAll(".search-result-card").length ?? 0,
      };
    if (action === "more") void session.more();
    else void session.retry();
  }
  const patterns = useMemo(() => searchResultPatterns(terms), [terms]);
  const conditions = searchConditions(terms);
  const foldButton = (
    <button
      key="fold"
      className="channels-icon-action pane-header-action search-drawer-fold"
      type="button"
      aria-label={text.fold}
      data-tooltip={text.fold}
      onClick={fold}
    >
      <PaneActionIcon name={screen ? "back" : "fold"} />
    </button>
  );
  return (
    <aside
      id="workspace-search-results"
      className="search-results-pane"
      aria-labelledby={id}
      onFocusCapture={rememberRow}
      onClickCapture={rememberRow}
    >
      <header
        className="channels-pane-head"
        data-tauri-drag-region={dragRegion}
      >
        <div
          className="search-drawer-heading-row"
          data-tauri-drag-region={dragRegion}
        >
          {screen && foldButton}
          <div
            className="search-drawer-heading"
            data-tauri-drag-region={dragRegion}
          >
            <h2
              id={id}
              ref={heading}
              tabIndex={-1}
              data-tauri-drag-region={dragRegion}
            >
              {text.results}
            </h2>
            <p data-tauri-drag-region={dragRegion}>{terms}</p>
          </div>
          <button
            ref={editButton}
            className="channels-icon-action pane-header-action"
            type="button"
            aria-label={terms ? text.edit + ", " + terms : text.edit}
            data-tooltip={text.edit}
            onClick={edit}
          >
            <PaneActionIcon name="edit" />
          </button>
          {!screen && foldButton}
          <button
            className="channels-icon-action pane-header-action"
            type="button"
            onClick={dismiss}
            aria-label={text.close}
            data-tooltip={text.close}
          >
            <PaneActionIcon name="close" />
          </button>
        </div>
      </header>
      <div
        ref={list}
        data-update-content
        className="channels-pane-body search-result-list"
        aria-busy={loading}
      >
        {filesAllowed ? (
          <fieldset
            className="panel-tabs search-result-tabs"
            aria-label={text.results}
          >
            {(["posts", "files"] as const).map((kind) => (
              <button
                type="button"
                key={kind}
                className="panel-tabs__tab"
                aria-pressed={selected === kind}
                disabled={
                  !session || (!online && state?.[kind].status === "idle")
                }
                onClick={() => {
                  if (kind !== selected) cancelOpening();
                  void session?.select(kind);
                }}
              >
                {text[kind]}
                {state &&
                  (state[kind].items.length > 0 ||
                    state[kind].status === "ready") && (
                    <span className="search-count">
                      {state[kind].items.length}
                    </span>
                  )}
              </button>
            ))}
          </fieldset>
        ) : (
          <p className="search-kind-label">
            {text.posts}
            {state?.posts.status === "ready" || state?.posts.items.length
              ? ` · ${state.posts.items.length}`
              : ""}
          </p>
        )}
        <div className="search-result-conditions" ref={controls}>
          {teams && (
            <SearchScopeSelect
              team={team}
              teams={teams}
              scope={scope}
              language={language}
              change={changeScope}
              focusWhenRemoved={editButton}
            />
          )}
          {removed.length > 0 && (
            <SearchScopeNote removed={removed} language={language} />
          )}
          {conditions.length > 0 && (
            <fieldset className="search-conditions" aria-label={text.filters}>
              <span aria-hidden="true">{text.filters}</span>
              {conditions.map((condition, index) => {
                const label = conditionLabel(
                  condition,
                  language,
                  conditionName,
                );
                return (
                  <button
                    key={condition.start}
                    type="button"
                    className="search-condition"
                    aria-label={text.removeFilter(label)}
                    onClick={() => removeCondition(condition, index)}
                  >
                    <span>{label}</span>
                    <span aria-hidden="true">×</span>
                  </button>
                );
              })}
            </fieldset>
          )}
        </div>

        {!online && (
          <p
            className="panel-text--secondary search-result-explanation"
            role="status"
          >
            {text.offline}
          </p>
        )}
        {tab && tab.retentionTime > 0 && (
          <p className="panel-text--secondary search-result-explanation">
            {text.retention}
          </p>
        )}
        {loading && !hasRows && (
          <PanelState
            variant="pending"
            ref={waitingNotice}
            role="status"
            message={text.loading(scopeName)}
          />
        )}
        {empty && (
          <PanelState
            variant="empty"
            title={text.empty(terms)}
            message={
              filesAllowed ? text.emptyWithTab(selected) : text.emptyHint
            }
            action={
              <button
                type="button"
                className="panel-state__action search-edit-link"
                onClick={edit}
              >
                {text.edit}
              </button>
            }
          />
        )}
        {!terms && (
          <PanelState
            variant="empty"
            title={text.emptyQuery}
            message={text.emptyQueryHint}
          />
        )}
        {scopeUnavailable && (
          <PanelState
            variant="error"
            title={text.teamUnavailable}
            message={
              teams ? text.teamUnavailableResults : text.teamUnavailableEdit
            }
            action={
              !teams && <PanelRetry onClick={edit}>{text.edit}</PanelRetry>
            }
          />
        )}
        {!scopeUnavailable && (issue || retrying) && online && (
          <PanelState
            variant="error"
            title={
              issue && (
                <span role="alert">
                  {issue === text.failed ? failedIn : issue}
                </span>
              )
            }
            action={
              <PanelRetry
                ref={retryControl}
                aria-disabled={pending}
                onClick={() => {
                  if (pending) return;
                  setRetrying(true);
                  retry();
                }}
              >
                {text.retry}
              </PanelRetry>
            }
          />
        )}
        {failed && !hasRows && (
          <PanelState
            variant="error"
            title={
              <span role="alert">{denied ? text.unavailable : failedIn}</span>
            }
            action={
              !denied &&
              online && (
                <PanelRetry ref={tabAction} onClick={() => requestTab("retry")}>
                  {text.retry}
                </PanelRetry>
              )
            }
          />
        )}
        {hasRows && (
          <ul>
            {selected === "posts"
              ? state?.posts.items.map((row) => (
                  <SearchPostResult
                    key={row.id}
                    row={row}
                    author={row.userId ? authorName(row.userId) : undefined}
                    profile={
                      row.userId ? authorProfile?.(row.userId) : undefined
                    }
                    channel={channelName(row.channelId)}
                    language={language}
                    formatDate={formatDate}
                    pattern={patterns.post}
                    matches={state.posts.matches?.[row.id]}
                    online={online}
                    restored={restore?.id === row.id}
                    open={(button) =>
                      activate(
                        { kind: "post", id: row.id },
                        button,
                        list.current?.scrollTop ?? 0,
                      )
                    }
                  />
                ))
              : state?.files.items.map((row) => (
                  <SearchFileResult
                    list={{ id, files: state.files.items }}
                    readFile={readFile}
                    cancelOpening={cancelOpening}
                    key={row.id}
                    row={row}
                    author={row.userId ? authorName(row.userId) : undefined}
                    channel={channelName(row.channelId)}
                    language={language}
                    formatDate={formatDate}
                    pattern={patterns.file}
                    online={online}
                    restored={
                      restore?.id === row.id || restore?.id === row.id + ":name"
                    }
                    open={(button) =>
                      activate(
                        { kind: "file", id: row.id },
                        button,
                        list.current?.scrollTop ?? 0,
                      )
                    }
                  />
                ))}
          </ul>
        )}
        {hasRows && (showRefresh || canContinue || failed) && (
          <div className="search-result-edge">
            {showRefresh && (
              <PanelState
                variant="refresh"
                message={text.updating}
                role="status"
              />
            )}
            {(canContinue || failed) && (
              <PanelState
                variant={failed ? "stale" : "empty"}
                role={failed ? "alert" : undefined}
                message={failed ? text.failed : undefined}
                action={
                  canContinue && (
                    <PanelRetry
                      ref={tabAction}
                      aria-disabled={loading}
                      onClick={() => requestTab(failed ? "retry" : "more")}
                    >
                      {failed ? text.retry : text.more}
                    </PanelRetry>
                  )
                }
              />
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
