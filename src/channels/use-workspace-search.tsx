import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { ResultSource } from "../entry/use-result-browser.ts";
import type { NameFormat } from "../mattermost/channel-profiles.ts";
import type { JoinedTeam } from "../mattermost/joined-teams.ts";
import { PaneActionIcon } from "./PaneActionIcon.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import type {
  SearchAccount,
  SearchDraft,
  SearchInput,
} from "./SearchDialog.tsx";
import type { SearchRoomName } from "./SearchFilterField.tsx";
import { SearchMark } from "./SearchMark.tsx";
import type { SearchPanelFocus, SearchSession } from "./SearchResultsPanel.tsx";
import {
  changeSearchScope,
  removeSearchConditions,
  searchChannelValue,
} from "./search-conditions.ts";
import { searchCopy } from "./search-copy.ts";
import {
  openSearchResults,
  searchRowsDenied,
  searchRowsUnauthorized,
} from "./search-results-session.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./search.css";

const SearchDialog = lazy(async () => ({
  default: (await import("./SearchDialog.tsx")).SearchDialog,
}));
const SearchResultsPanel = lazy(async () => ({
  default: (await import("./SearchResultsPanel.tsx")).SearchResultsPanel,
}));

const noSubscription = () => () => {};
const noResults = () => null;
const isAvailableScope = (
  teams: readonly JoinedTeam[],
  teamId: string | null,
) =>
  teamId === null ? teams.length > 1 : teams.some(({ id }) => id === teamId);

type DraftSlot = SearchSource["draft"];
type SearchForm = {
  id: number;
  initial: SearchDraft;
  slot: DraftSlot;
  opener: HTMLElement | null;
};
type SearchEdit = { removed: readonly string[]; focus?: SearchPanelFocus };
// Team workspaces can remount while the same signed connection remains open.
const drafts = new WeakMap<SearchAccount, Map<string, DraftSlot>>();
function teamSearchDraft(account: SearchAccount, teamId: string) {
  let teams = drafts.get(account);
  if (!teams) {
    teams = new Map();
    drafts.set(account, teams);
  }
  let draft = teams.get(teamId);
  if (!draft) {
    draft = { current: null };
    teams.set(teamId, draft);
  }
  return draft;
}
type SearchOwner = "dialog" | "results";
type SearchSource = Extract<ResultSource, { kind: "search" }>;
type RestoredSearchRow = {
  id: string;
  scroll: number;
  reveal: boolean;
  index: number;
};
type SearchRun =
  | {
      owner: "dialog";
      draft?: SearchDraft;
      origin?: AbortSignal;
      onOpened?: () => void;
      removed?: readonly string[];
    }
  | ({ owner: "results" } & SearchEdit);

export function useWorkspaceSearch(
  workspace: Pick<
    TeamWorkspace,
    "team" | "teamChoice" | "online" | "sessionIssue"
  > & {
    connection: SearchAccount;
    policy: {
      server: {
        value: Pick<
          NonNullable<TeamWorkspace["policy"]["server"]["value"]>,
          "search"
        > | null;
      };
    };
  },
  language: EntryLanguage,
  names: {
    format?: NameFormat;
    roomName: SearchRoomName;
    channel: (id: string, allTeams?: boolean) => string | undefined;
    author: (id: string) => string | undefined;
    authorProfile?: (id: string) => ProfileAvatarIdentity | undefined;
    condition: (
      kind: "channel" | "author",
      value: string,
    ) => string | undefined;
  },
  navigation: {
    open: (
      source: Omit<SearchSource, "reading">,
      id: string,
      origin: HTMLElement,
      scroll: number,
    ) => void;
    release: (session: SearchSession) => void;
    cancelOpening: () => void;
    stop: (session: SearchSession) => void;
    clear: () => void;
    beforeSearch?: () => void;
    showResults?: () => void;
  },
) {
  const { team, connection, online, policy, sessionIssue } = workspace;
  const settings = policy.server.value?.search;
  const policyKey = settings
    ? [settings.allTeams, settings.files, settings.archivedChannels].join("/")
    : "";
  const text = searchCopy[language];
  const [form, setForm] = useState<SearchForm | null>(null);
  const nextFormId = useRef(0);
  const queryInput = useRef<HTMLInputElement>(null);
  const closeChoices = useRef<(() => boolean) | null>(null);
  const open = form !== null;
  const [pending, setPending] = useState<SearchOwner | null>(null);
  const [issues, setIssues] = useState<Partial<Record<SearchOwner, string>>>(
    {},
  );
  const [directory, setDirectory] = useState<{
    account: SearchAccount;
    teams: readonly JoinedTeam[] | null;
    failed: boolean;
  } | null>(null);
  const [entry, setEntry] = useState<
    | ({
        query: SearchInput;
        result: SearchSession | null;
        draft: DraftSlot;
        policyKey: string;
      } & SearchEdit)
    | null
  >(null);
  const allTeams = settings?.allTeams === true;
  const loadTeams = allTeams && (open || entry !== null);
  const membership = JSON.stringify(
    workspace.teamChoice.teams.map(({ id, name, displayName }) => [
      id,
      name,
      displayName,
    ]),
  );
  const teamRead = useRef<{
    connection: SearchAccount;
    team: JoinedTeam;
    membership: string;
    token: AbortController;
  } | null>(null);
  const observedDirectory =
    directory?.account === connection ? directory : null;
  const knownTeams = observedDirectory?.teams ?? null;
  const teams =
    knownTeams ??
    (form?.initial.scope && form.initial.scope.id !== team.id
      ? [team, form.initial.scope]
      : [team]);
  const lostScope = Boolean(
    allTeams &&
      knownTeams &&
      entry &&
      !isAvailableScope(knownTeams, entry.query.scope?.id ?? null),
  );
  const canChooseResultScope = allTeams && knownTeams && knownTeams.length > 1;
  const retainedDraft = useMemo(
    () => teamSearchDraft(connection, team.id),
    [connection, team.id],
  );
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => () => teamRead.current?.token.abort(), []);
  useEffect(() => {
    const previous = teamRead.current;
    if (!loadTeams) {
      previous?.token.abort();
      teamRead.current = null;
      return;
    }
    // A lookup begun in the editor can finish in the results pane.
    if (
      !open &&
      previous?.connection === connection &&
      previous.team === team &&
      previous.membership === membership &&
      !previous.token.signal.aborted
    )
      return;
    previous?.token.abort();
    const read = new AbortController();
    teamRead.current = { connection, team, membership, token: read };
    connection.readJoinedTeams().then(
      (saved) => {
        if (!read.signal.aborted && saved)
          setDirectory({
            account: connection,
            teams: saved.teams,
            failed: false,
          });
      },
      () => {
        if (!read.signal.aborted)
          setDirectory((current) => ({
            account: connection,
            teams: current?.account === connection ? current.teams : null,
            failed: true,
          }));
      },
    );
  }, [loadTeams, open, connection, team, membership]);
  const request = useRef<{
    token: AbortController;
    owner: SearchOwner;
    teamId: string | null;
  } | null>(null);
  const result = useRef<SearchSession | null>(null);
  useLayoutEffect(() => {
    if (!allTeams || !knownTeams) return;
    const active = request.current;
    if (active && !isAvailableScope(knownTeams, active.teamId)) {
      active.token.abort();
      request.current = null;
      setPending(null);
    }
    if (lostScope && entry?.result) {
      const lost = entry.result;
      lost.close();
      if (result.current === lost) result.current = null;
      setEntry((current) =>
        current && current.result === lost
          ? { ...current, result: null }
          : current,
      );
    }
  }, [allTeams, knownTeams, lostScope, entry?.result]);
  const [restore, setRestore] = useState<RestoredSearchRow | null>(null);
  const clearPosition = navigation.clear;
  const stop = navigation.stop;
  const release = useEffectEvent(() => {
    if (result.current) navigation.release(result.current);
  });
  const trigger = useRef<HTMLButtonElement>(null);
  const returnButton = useRef<HTMLButtonElement>(null);
  const drawerHeading = useRef<HTMLHeadingElement>(null);
  const drawerEdit = useRef<HTMLButtonElement>(null);
  const drawerPlace = useRef<(() => RestoredSearchRow | null) | null>(null);
  const focusReturn = useRef(false);
  useLayoutEffect(() => {
    if (collapsed && focusReturn.current) {
      focusReturn.current = false;
      returnButton.current?.focus({ preventScroll: true });
    }
  }, [collapsed]);
  function collapse(place: RestoredSearchRow | null, focus = false) {
    if (!entry || collapsed) return;
    setRestore(place);
    focusReturn.current = focus;
    setCollapsed(true);
  }
  function fold(focus: boolean) {
    navigation.cancelOpening();
    collapse(drawerPlace.current?.() ?? null, focus);
  }

  const previousPolicy = useRef(policyKey);
  const restoreTrigger = useRef<{
    layer: "editor" | "results";
    opener: HTMLElement | null;
  } | null>(null);
  useLayoutEffect(() => {
    const restore = restoreTrigger.current;
    if (!restore || (restore.layer === "editor" ? open : entry !== null))
      return;
    restoreTrigger.current = null;
    const target = [restore.opener, drawerEdit.current, trigger.current].find(
      (button) => button?.isConnected && !button.closest("[inert], [hidden]"),
    );
    target?.focus({ preventScroll: true });
  }, [open, entry]);
  useLayoutEffect(() => {
    if (previousPolicy.current === policyKey) return;
    previousPolicy.current = policyKey;
    setCollapsed(false);
    setRestore(null);
    if (result.current) stop(result.current);
    request.current?.token.abort();
    request.current = null;
    setPending(null);
    setIssues({});
    if (result.current) {
      result.current.close();
      result.current = null;
      if (!open)
        restoreTrigger.current = { layer: "results", opener: trigger.current };
    }
    setEntry(null);
  }, [policyKey, open, stop]);
  useLayoutEffect(
    () => () => {
      request.current?.token.abort();
      release();
    },
    [],
  );
  function closeDialog() {
    if (request.current?.owner === "dialog") {
      request.current.token.abort();
      request.current = null;
      setPending(null);
    }
    setIssues((current) => ({ ...current, dialog: undefined }));
    // The modal or compact drawer keeps its opener inert until dismissal commits.
    if (form) restoreTrigger.current = { layer: "editor", opener: form.opener };
    else if (entry && !collapsed)
      restoreTrigger.current = { layer: "results", opener: trigger.current };
    setForm(null);
  }
  function leaveSearchSource() {
    navigation.beforeSearch?.();
    navigation.cancelOpening();
    clearPosition();
  }
  function leaveResults() {
    if (result.current) stop(result.current);
    setCollapsed(false);
    setRestore(null);
    request.current?.token.abort();
    request.current = null;
    setPending(null);
    setForm(null);
    setIssues({});
    result.current?.close();
    result.current = null;
    setEntry(null);
  }
  function dismiss() {
    clearPosition();
    closeDialog();
    leaveResults();
  }
  function clearSearch() {
    retainedDraft.current = null;
    leaveResults();
    restoreTrigger.current = { layer: "results", opener: trigger.current };
  }
  function currentQuery(): SearchInput {
    return {
      terms: entry?.query.terms ?? "",
      scope: settings?.allTeams && entry ? entry.query.scope : team,
      kind:
        settings?.files && entry
          ? (entry.result?.getSnapshot().selected ?? entry.query.kind)
          : "posts",
    };
  }
  function openForm(
    initial: SearchDraft,
    slot: DraftSlot,
    opener: HTMLElement | null,
  ) {
    setIssues((current) => ({ ...current, dialog: undefined }));
    setForm({ id: ++nextFormId.current, initial, slot, opener });
  }
  function edit(
    slot: DraftSlot,
    opener: HTMLElement | null,
    initial = slot.current ?? currentQuery(),
  ) {
    navigation.cancelOpening();
    openForm(initial, slot, opener);
  }
  async function run(query: SearchInput, options: SearchRun) {
    const { owner, removed = [] } = options;
    const panel = owner === "results";
    const origin = options.owner === "dialog" ? options.origin : undefined;
    if (
      (!panel && request.current?.owner === "dialog") ||
      origin?.aborted ||
      (allTeams &&
        knownTeams &&
        !isAvailableScope(knownTeams, query.scope?.id ?? null))
    )
      return false;
    const focus = options.owner === "results" ? options.focus : undefined;
    const interrupted = !panel && request.current?.owner === "results";
    setIssues((current) => ({
      ...current,
      [owner]: undefined,
      ...(interrupted ? { results: text.interrupted } : {}),
    }));
    request.current?.token.abort();
    request.current = null;
    const nextEntry = {
      query,
      policyKey,
      removed,
      focus,
      draft: entry?.query === query ? entry.draft : { current: null },
    };
    if (panel) {
      leaveSearchSource();
      result.current?.close();
      result.current = null;
      setRestore(null);
      setEntry({ ...nextEntry, result: null });
      if (!query.terms) {
        setPending(null);
        return true;
      }
    }
    const issue = (message: string) =>
      setIssues((current) => ({ ...current, [owner]: message }));
    const token = new AbortController();
    const leaveOrigin = () => {
      token.abort();
      if (request.current?.token === token) setForm(null);
    };
    origin?.addEventListener("abort", leaveOrigin, { once: true });
    request.current = { token, owner, teamId: query.scope?.id ?? null };
    setPending(owner);
    let source: "storage" | "network" = "storage";
    try {
      if (
        query.scope &&
        !(await connection.rememberTeamSearch(query.scope.id, query.terms))
      )
        throw Error("Team no longer present");
      token.signal.throwIfAborted();
      if (!online) {
        issue(text.offline);
        return false;
      }
      if (!settings) {
        issue(text.readError);
        return false;
      }
      source = "network";
      const timeZone = await connection.readSearchTimezone(token.signal);
      token.signal.throwIfAborted();
      const session = openSearchResults(connection, {
        teamId: query.scope?.id ?? null,
        terms: query.terms,
        isOrSearch: false,
        includeDeletedChannels: settings.archivedChannels,
        timeZone,
      });
      if (!panel) leaveSearchSource();
      result.current?.close();
      result.current = session;
      setRestore(null);
      if (options.owner === "dialog") {
        if (form && options.draft && form.slot.current === options.draft)
          form.slot.current = null;
        setCollapsed(false);
        navigation.showResults?.();
        options.onOpened?.();
        setIssues({});
        setForm(null);
      }
      setEntry({ ...nextEntry, result: session });
      void session.select(query.kind);
      return true;
    } catch (cause) {
      if (token.signal.aborted) return false;
      const failure = workspaceFailure(cause, source);
      if (failure === "session" || failure === "unauthorized")
        sessionIssue(failure);
      else if (source === "storage") issue(text.saveError);
      else if (failure === "forbidden") issue(text.unavailable);
      else issue(panel ? text.failed : text.readError);
      return false;
    } finally {
      origin?.removeEventListener("abort", leaveOrigin);
      if (request.current?.token === token) {
        request.current = null;
        setPending(null);
      }
    }
  }
  const session =
    !lostScope && entry?.policyKey === policyKey ? entry.result : null;
  const state = useSyncExternalStore(
    session?.subscribe ?? noSubscription,
    session?.getSnapshot ?? noResults,
  );
  const tab = state?.[state.selected];
  const denied = searchRowsDenied(tab?.error);
  const unauthorized = searchRowsUnauthorized(tab?.error);
  useEffect(() => {
    if (unauthorized) sessionIssue("unauthorized");
  }, [unauthorized, sessionIssue]);
  const scopeLabel =
    entry && entry.query.scope?.id !== team.id
      ? entry.query.scope?.displayName || entry.query.scope?.name || text.all
      : null;
  const panelKey = entry ? JSON.stringify(entry.query) : undefined;
  return {
    session,
    policyKey,
    panelKey,
    rows: denied ? undefined : tab?.items,
    collapse,
    collapseOutside: () => fold(false),
    returnTrigger: entry && entry.policyKey === policyKey && (
      <button
        ref={returnButton}
        type="button"
        className="search-drawer-return"
        data-tooltip={text.back}
        aria-expanded={!collapsed}
        aria-label={`${text.back}, ${entry.query.terms}`}
        onClick={() => {
          if (collapsed) setCollapsed(false);
          else fold(true);
        }}
      >
        <PaneActionIcon name="results" />
        <span>{text.back}</span>
      </button>
    ),
    resume: collapsed && entry ? () => setCollapsed(false) : null,
    restoreSource(source: SearchSource, row: RestoredSearchRow) {
      if (source.policy !== policyKey) return false;
      if (result.current !== source.model) result.current?.close();
      result.current = source.model;
      setCollapsed(false);
      setEntry({
        draft: source.draft,
        query: source.query,
        result: source.model,
        policyKey,
        removed: [],
      });
      setRestore(row);
      return true;
    },
    dismiss,
    leaveResults,
    abortPending: navigation.cancelOpening,
    back: open
      ? () => {
          if (!closeChoices.current?.()) closeDialog();
        }
      : !collapsed && entry && entry.policyKey === policyKey
        ? () => fold(true)
        : null,
    openInConversation(
      room: Parameters<typeof searchChannelValue>[0] | null,
      opener: HTMLElement | null,
    ) {
      if (open) {
        queryInput.current?.focus();
        return;
      }
      if (!room) {
        edit(retainedDraft, opener);
        return;
      }
      edit({ current: null }, opener, {
        scope: team,
        kind: "posts",
        terms: `in:${searchChannelValue(room)} `,
      });
    },
    fromHashtag(terms: string) {
      // The same query keeps its mounted panel while its rows are replaced.
      if (
        entry?.query.terms === terms &&
        entry.query.scope?.id === team.id &&
        entry.query.kind === "posts"
      )
        drawerHeading.current?.focus({ preventScroll: true });
      setCollapsed(false);
      navigation.showResults?.();
      void run(
        { terms, scope: team, kind: "posts" },
        { owner: "results", removed: [] },
      );
    },
    async fromCommand(
      terms: string,
      origin: AbortSignal,
      onOpened: () => void,
      opener: HTMLElement | null,
    ) {
      if (request.current?.owner === "dialog" || origin.aborted) return false;
      const argument = terms.trim();
      if (!argument) {
        edit(retainedDraft, opener);
        onOpened();
        return true;
      }
      const query = { ...currentQuery(), terms: argument };
      openForm(query, { current: null }, opener);
      return run(query, { owner: "dialog", origin, onOpened });
    },
    trigger: (
      <div
        className="channels-search-field"
        data-has-query={Boolean(entry) || undefined}
      >
        <button
          ref={trigger}
          className="channels-search-trigger"
          type="button"
          aria-haspopup="dialog"
          aria-label={text.open}
          onClick={(event) => edit(retainedDraft, event.currentTarget)}
        >
          <SearchMark />
          <span>
            {entry?.query.terms || text.open}
            {entry?.query.terms && scopeLabel && ` · ${scopeLabel}`}
          </span>
        </button>
        {entry && (
          <button
            className="channels-search-clear"
            type="button"
            aria-label={text.clear}
            data-tooltip={text.clear}
            onClick={clearSearch}
          >
            <PaneActionIcon name="close" />
          </button>
        )}
      </div>
    ),
    dialog: form && (
      <Suspense fallback={null}>
        <SearchDialog
          key={form.id}
          account={connection}
          team={team}
          anchor={trigger}
          input={queryInput}
          closeChoices={closeChoices}
          nameFormat={names.format ?? "username"}
          roomName={names.roomName}
          initial={form.initial}
          allTeams={allTeams}
          teams={teams}
          directoryError={allTeams && observedDirectory?.failed === true}
          directoryKnown={knownTeams !== null}
          files={settings?.files === true}
          language={language}
          issue={issues.dialog ?? null}
          close={closeDialog}
          retainedDraft={form.slot}
          pending={pending === "dialog"}
          submit={(query, draft) =>
            void run(query, { owner: "dialog", draft, removed: draft.removed })
          }
        />
      </Suspense>
    ),
    panel: !collapsed && entry && entry.policyKey === policyKey && (
      <Suspense fallback={null}>
        <SearchResultsPanel
          key={panelKey}
          session={session}
          fold={() => fold(true)}
          place={drawerPlace}
          editButton={drawerEdit}
          heading={drawerHeading}
          kind={entry.query.kind}
          pending={pending === "results"}
          issue={issues.results ?? null}
          retry={() =>
            void run(entry.query, {
              owner: "results",
              removed: entry.removed,
              focus: entry.focus,
            })
          }
          removed={entry.removed}
          focus={entry.focus}
          scope={entry.query.scope}
          scopeUnavailable={lostScope}
          team={team}
          teams={canChooseResultScope ? teams : undefined}
          changeScope={(scope) => {
            const change = changeSearchScope(entry.query.terms);
            void run(
              { ...currentQuery(), scope, terms: change.terms },
              {
                owner: "results",
                removed: change.removed,
                focus: { kind: "scope" },
              },
            );
          }}
          removeCondition={(condition, index) => {
            void run(
              {
                ...currentQuery(),
                terms: removeSearchConditions(entry.query.terms, [condition]),
              },
              {
                owner: "results",
                removed: [],
                focus: { kind: "filter", index },
              },
            );
          }}
          conditionName={(kind, value) =>
            entry.query.scope?.id === team.id
              ? names.condition(kind, value)
              : undefined
          }
          restore={restore}
          activate={(source, origin, scroll) => {
            if (!session) return;
            navigation.open(
              {
                kind: "search",
                model: session,
                query: entry.query,
                draft: entry.draft,
                tab: source.kind === "file" ? "files" : "posts",
                policy: policyKey,
              },
              source.id,
              origin,
              scroll,
            );
          }}
          terms={entry.query.terms}
          filesAllowed={settings?.files === true}
          language={language}
          online={online}
          channelName={(id) => names.channel(id, entry.query.scope === null)}
          cancelOpening={navigation.cancelOpening}
          readFile={(channel, id, signal) =>
            connection.readChannelFile(channel, id, signal)
          }
          authorName={names.author}
          authorProfile={names.authorProfile}
          edit={(event) => edit(entry.draft, event.currentTarget)}
          dismiss={clearSearch}
        />
      </Suspense>
    ),
  };
}
