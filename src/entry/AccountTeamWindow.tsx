import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AutocompleteCommand } from "../../vendor/mattermost/index.js";
import {
  type ChannelBookmarkWrites,
  createChannelBookmarkWrites,
} from "../channels/channel-bookmark-writes.ts";
import { channelVisitsFor } from "../channels/channel-visit.ts";
import {
  ComposerFormattingPreferences,
  type FormattingVerifications,
  observeComposerFormatting,
} from "../channels/composer-formatting-preferences.ts";
import { directConversationNavigation } from "../channels/direct-conversation-navigation.ts";
import { groupConversationNavigation } from "../channels/group-conversation-navigation.ts";
import { inspectConversationTarget } from "../channels/inspect-conversation-target.ts";
import { namedChannelNavigation } from "../channels/named-channel-navigation.ts";
import {
  PrivateMessages,
  privateMessages,
} from "../channels/PrivateSystemMessages.tsx";
import {
  createAccountRosterCheck,
  createReadStateChecks,
} from "../channels/read-state-checks.ts";
import {
  ChannelEventTargetContext,
  useAccountPostObserver,
} from "../channels/use-account-post-observer.ts";
import { useWorkspaceBack } from "../channels/use-workspace-back.ts";
import {
  useAccountPolicy,
  useDeviceOnline,
} from "../channels/use-workspace-read";
import { prepareSavedAuthors } from "../channels/warm-author-profiles.ts";
import { withAbortSignals } from "../device/abort-signal.ts";
import {
  atDirectoryStep,
  directoryProblem,
} from "../mattermost/account-directory-error";
import { matchesAndroidPush } from "../mattermost/android-push.ts";
import type { KnownChannelName } from "../mattermost/conversation-link-identifier.ts";
import type { RegisterNotificationReading } from "../mattermost/desktop-notifications.ts";
import {
  type JoinedTeam,
  type JoinedTeams,
  orderJoinedTeams,
  type VerifiedTeamIcon,
} from "../mattermost/joined-teams";
import { openAccountRestConnection } from "../mattermost/native-rest";
import { waitForActiveRead } from "../mattermost/read-reconciliation.ts";
import type {
  AccountThreadReads,
  ThreadReadCoordination,
} from "../mattermost/thread-read-coordination";
import {
  AccountDisplayLanguage,
  type AccountDisplayLanguages,
  useAccountDisplayLanguage,
} from "./account-display-language.ts";
import { EntryWindow } from "./EntryWindow";
import { FirstTeamChoice, type FirstTeamSelection } from "./FirstTeamChoice";
import { type EntryLanguage, entryText } from "./language";
import { SavedServerPicker } from "./SavedServerPicker";
import { ServerSignIn } from "./ServerSignIn";
import { SignedLinkOpeningWindow } from "./SignedLinkOpeningWindow";
import { firstTeamText, teamText } from "./team-text";
import {
  type AccountDisplayTimezone,
  useAccountDisplayTimezone,
} from "./use-account-display-timezone.ts";
import {
  type MessageNavigation,
  useMessageNavigation,
} from "./use-message-navigation";
import "./connect.css";
import "./team-window.css";

import { resumeChannelsLink } from "../mattermost/route-channels-link";
import type {
  SignedLinkOpening,
  SystemPostRequest,
} from "./use-system-permalink";

type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
type SessionCleanup = { confirmed: boolean; cause: unknown };
export type TeamWorkspace = {
  displayTimezone?: AccountDisplayTimezone;
  serverUrl: string;
  userId: string;
  team: JoinedTeam;
  connection: Connection;
  commandCatalog: readonly AutocompleteCommand[] | null;
  bookmarkWrites: ChannelBookmarkWrites;
  threadReads: AccountThreadReads;
  directoryNotice: Issue | null;
  directoryCode?: string;
  checkPersonalRead: ReturnType<typeof createReadStateChecks>;
  teamChoice: {
    teams: readonly JoinedTeam[];
    select: (team: JoinedTeam) => Promise<boolean>;
    refresh: (
      signal: AbortSignal,
      verifiedIcon?: VerifiedTeamIcon,
    ) => Promise<boolean>;
    iconRevision?: number;
  };
  messages: MessageNavigation;
  systemPost?: SystemPostRequest;
  policy: ReturnType<typeof useAccountPolicy>;
  online: boolean;
  sessionIssue: (issue: "session" | "unauthorized") => void;
  exit: {
    cleanup: SessionCleanup | null;
    run: (
      mode: "server" | "device",
    ) => Promise<"unconfirmed" | "cleanup" | undefined>;
  };
};
type Props = {
  serverUrl: string;
  userId: string;
  openConnection?: typeof openAccountRestConnection;
  registerReading?: RegisterNotificationReading;
  formattingVerifications?: FormattingVerifications;
  claimPreparedConnection?: () => Promise<Connection>;
  threadReads: ThreadReadCoordination;
  displayLanguages: AccountDisplayLanguages;
  siteName?: string;
  deviceServers?: {
    installations: readonly string[];
    select: (url: string) => Promise<void>;
    restore: (url: string, signal: AbortSignal) => Promise<string[]>;
    connect: Parameters<typeof ServerSignIn>[0]["connect"];
    changed: Parameters<typeof ServerSignIn>[0]["onAccountChanged"];
  };
  language: EntryLanguage;
  onDisplayLanguageChanged?: (locale: EntryLanguage | undefined) => void;
  onSessionEnded: (connection: Connection | null) => void;
  systemPost?: SystemPostRequest;
  opening?: SignedLinkOpening;
  linkNotice?: ReactNode;
  children: (workspace: TeamWorkspace) => ReactNode;
};

export function AccountTeamWindow(props: Props) {
  const [attempt, setAttempt] = useState(0);
  // Remount the account scope before rendering a replacement login or retrying storage.
  return (
    <AccountWindow
      key={JSON.stringify([props.serverUrl, props.userId, attempt])}
      {...props}
      claimPreparedConnection={
        attempt === 0 ? props.claimPreparedConnection : undefined
      }
      retry={() => setAttempt((value) => value + 1)}
    />
  );
}

type Problem = Exclude<ReturnType<typeof directoryProblem>, string>;
type Issue = Problem["issue"] | "offline" | "noCache" | "chooseFailed";
type Notice = Issue | Problem | null;
type TeamChoiceRequest =
  | { kind: "workspace"; onAccepted: () => void }
  | { kind: "first"; onAccepted: () => void }
  | {
      kind: "message";
      signal: AbortSignal;
      onAccepted: () => void;
      channelId: string | null;
      fromTeam?: string;
    };
function issueOf(notice: Notice) {
  return typeof notice === "object" ? (notice?.issue ?? null) : notice;
}

function AccountWindow({
  serverUrl,
  userId,
  claimPreparedConnection,
  formattingVerifications,
  openConnection = openAccountRestConnection,
  registerReading,
  threadReads,
  displayLanguages,
  siteName,
  deviceServers,
  language,
  onDisplayLanguageChanged,
  onSessionEnded,
  children,
  systemPost,
  opening,
  linkNotice,
  retry,
}: Props & { retry: () => void }) {
  const text = teamText[language];
  const [directory, setDirectory] = useState<JoinedTeams | null>(null);
  const [iconRevision, setIconRevision] = useState(0);
  const [report, setNotice] = useState<Notice>(null);
  const notice = issueOf(report);
  const directoryCode = typeof report === "object" ? report?.code : undefined;
  const [choosing, setChoosing] = useState(false);
  const [firstChoice, setFirstChoice] = useState<FirstTeamSelection | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [accountName, setAccountName] = useState("");
  const [servers, setServers] = useState<"list" | "add" | "return" | null>(
    null,
  );
  const [restoreOtherServer, setRestoreOtherServer] = useState(false);
  const [updatedInstallations, setUpdatedInstallations] = useState<string[]>();
  const selectSaved = deviceServers?.select;
  const restoreSaved = deviceServers?.restore;
  const installations = updatedInstallations ?? deviceServers?.installations;
  const addServer = useMemo(() => {
    if (!selectSaved || !restoreSaved || !installations) return;
    const restoreSelection = restoreSaved;
    async function restore(signal: AbortSignal) {
      const latest = await restoreSelection(serverUrl, signal);
      signal.throwIfAborted();
      setUpdatedInstallations(latest);
    }
    return {
      installations,
      async select(url: string, signal: AbortSignal) {
        if (url !== serverUrl) return selectSaved(url);
        await restore(signal);
        setRestoreOtherServer(true);
        setServers(null);
      },
      async onBack(signal: AbortSignal) {
        await restore(signal);
        setServers("return");
      },
    };
  }, [installations, restoreSaved, selectSaved, serverUrl]);
  const [needsTeam, setNeedsTeam] = useState<SystemPostRequest | null>(null);
  const picker = systemPost !== undefined && needsTeam === systemPost;
  const connection = useRef<Connection | null>(null);
  const responses = useRef<ReturnType<typeof privateMessages> | null>(null);
  const formatting = useRef<ReturnType<
    typeof observeComposerFormatting
  > | null>(null);
  const [bookmarkWrites] = useState(createChannelBookmarkWrites);
  const personalChecks = useRef<ReturnType<
    typeof createReadStateChecks
  > | null>(null);
  const readScope = useRef<AccountThreadReads | null>(null);
  const exiting = useRef<"working" | "cleanup" | null>(null);
  const [cleanup, setCleanup] = useState<SessionCleanup | null>(null);
  const online = useDeviceOnline();
  const policy = useAccountPolicy(
    directory ? connection.current : null,
    online,
  );
  const displayLanguage = useAccountDisplayLanguage(
    directory ? connection.current : null,
    {
      online,
      policy: policy.server.value,
      policyConfirmed: policy.server.status === "ready",
    },
    onDisplayLanguageChanged,
    displayLanguages.bind(serverUrl, userId),
  );
  const invalidation = useRef<
    ((issue: "session" | "unauthorized") => void) | null
  >(null);
  const sessionIssue = useCallback(
    (issue: "session" | "unauthorized") => invalidation.current?.(issue),
    [],
  );
  const displayTimezone = useAccountDisplayTimezone(
    directory ? connection.current : null,
    online,
    sessionIssue,
  );
  const reportRead = useCallback(
    (error: unknown) => {
      if (!connection.current || exiting.current) return;
      const problem = directoryProblem(error);
      if (typeof problem === "string") sessionIssue(problem);
      else setNotice(problem);
    },
    [sessionIssue],
  );
  const writes = useRef(Promise.resolve());
  const enqueue: MessageNavigation["enqueue"] = useCallback((work) => {
    const result = writes.current.then(work);
    writes.current = result.then(
      () => {},
      () => {},
    );
    return result;
  }, []);
  const selectedTeamId = directory?.selectedTeam;
  const eventAccount = directory?.teams.length ? connection.current : null;
  const events = useAccountPostObserver(
    eventAccount,
    sessionIssue,
    policy.retry,
    personalChecks.current
      ? {
          preferredTeam: selectedTeamId ?? directory?.teams[0]?.id,
          check: personalChecks.current,
          report: reportRead,
        }
      : undefined,
    responses.current,
  );
  const { active: activeReading, scheduledPosts } = events;
  useLayoutEffect(() => {
    if (!eventAccount || !registerReading) return;
    return registerReading(
      serverUrl,
      userId,
      (address) =>
        activeReading.current?.suppressDesktopNotification({
          ...address,
          account: eventAccount,
        }) ?? false,
    );
  }, [activeReading, eventAccount, registerReading, serverUrl, userId]);
  const schedulingEnabled = policy.server.value?.scheduledPostsEnabled === true;
  useLayoutEffect(() => {
    scheduledPosts.retainForSelection(
      schedulingEnabled && eventAccount && selectedTeamId && !picker
        ? { account: eventAccount, teamId: selectedTeamId }
        : null,
    );
  }, [scheduledPosts, schedulingEnabled, eventAccount, selectedTeamId, picker]);
  const selection = useRef(false);
  const readVersion = useRef(0);
  const retryRemoval = useRef<(() => void) | null>(null);
  const ended = useEffectEvent(onSessionEnded);
  const canReadAccountName = useEffectEvent(
    () => !systemPost || opening !== undefined,
  );
  const read = useCallback(
    async (
      current: Connection,
      isCurrent: () => boolean = () => true,
      checkedIcon?: VerifiedTeamIcon & { teamId: string },
    ) => {
      const version = ++readVersion.current;
      const active = () =>
        connection.current === current &&
        version === readVersion.current &&
        isCurrent();
      let snapshot: JoinedTeams | null;
      try {
        snapshot = await atDirectoryStep("snapshot", () =>
          current.readJoinedTeams(),
        );
        if (active() && snapshot?.selectedTeam)
          await prepareSavedAuthors(current, () => [userId], current.lifetime);
      } catch (error) {
        if (active()) throw error;
        return;
      }
      if (!active()) return;
      if (checkedIcon) {
        const selected = snapshot?.teams.find(
          (team) => team.id === snapshot.selectedTeam,
        );
        if (
          selected?.id !== checkedIcon.teamId ||
          (selected.lastTeamIconUpdate ?? 0) !== checkedIcon.version
        )
          return;
        setIconRevision(checkedIcon.revision);
      }
      setDirectory(snapshot);
      setNotice((previous) =>
        issueOf(previous) === "storage" ? null : previous,
      );
      return snapshot;
    },
    [userId],
  );
  const currentTeamButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (picker) currentTeamButton.current?.focus();
  }, [picker]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let acquired: Connection | null = null;
    let initial: JoinedTeams | null | undefined;
    function stopFormatting() {
      formatting.current?.close();
      formatting.current = null;
    }
    const rosterOwner = new AbortController();
    function withdraw() {
      rosterOwner.abort();
      personalChecks.current = null;
      stopFormatting();
      bookmarkWrites.abort();
      readScope.current?.close();
      readScope.current = null;
      connection.current = null;
      responses.current?.discardPersonal();
      responses.current = null;
      readVersion.current++;
      setChoosing(false);
      setFirstChoice(null);
      setLoading(true);
      setAccountName("");
      setDirectory(null);
      setNotice(null);
    }
    async function removeRejectedSession(current: Connection) {
      retryRemoval.current = null;
      setNotice(null);
      try {
        await current.signOutOnDevice();
        if (!signal.aborted) ended(current);
      } catch {
        if (!signal.aborted) {
          retryRemoval.current = () => void removeRejectedSession(current);
          setNotice("storage");
          setLoading(false);
        }
      }
    }
    let invalidated = false;
    let refreshVersion = 0;
    invalidation.current = (issue) => {
      if (signal.aborted || invalidated || !acquired || exiting.current) return;
      invalidated = true;
      withdraw();
      if (issue === "unauthorized") void removeRejectedSession(acquired);
      else ended(acquired);
    };
    async function load() {
      try {
        acquired = await (claimPreparedConnection
          ? claimPreparedConnection()
          : openConnection(serverUrl, userId));
        if (signal.aborted) {
          await acquired.close();
          return;
        }
        connection.current = acquired;
        responses.current = privateMessages();
        const current = acquired;
        const active = () => connection.current === current && !exiting.current;
        const lifetime = AbortSignal.any([
          signal,
          current.lifetime,
          rosterOwner.signal,
        ]);
        const verifyRoster = createAccountRosterCheck(
          lifetime,
          async (check) => {
            const published = await current.refreshJoinedTeams(
              check,
              "passive",
            );
            if (published && !check.aborted && active())
              await read(current, () => !check.aborted && active());
            return published;
          },
          reportRead,
        );
        personalChecks.current = createReadStateChecks(
          lifetime,
          channelVisitsFor(current).afterPending,
          reportRead,
          verifyRoster,
        );
        formatting.current = observeComposerFormatting(
          acquired,
          formattingVerifications,
        );
        readScope.current = threadReads.bind(serverUrl, userId, acquired);
        initial = await read(acquired);
      } catch (error) {
        if (signal.aborted) return;
        const problem = directoryProblem(error);
        if (problem === "session" || problem === "unauthorized") {
          withdraw();
          ended(acquired);
        } else {
          setNotice({ issue: "storage", code: problem.code });
          setLoading(false);
        }
        return;
      }
      if (signal.aborted) return;
      if (!initial?.selectedTeam && canReadAccountName())
        void readAccountName(acquired);
      await refresh();
    }
    async function readAccountName(current: Connection) {
      try {
        const saved = await current.readSavedProfiles({
          ids: [userId],
          usernames: [],
        });
        const profile = saved.profiles[userId];
        if (
          !signal.aborted &&
          connection.current === current &&
          profile?.id === userId
        )
          setAccountName(
            [profile.firstName.trim(), profile.lastName.trim()]
              .filter(Boolean)
              .join(" "),
          );
      } catch (cause) {
        if (!signal.aborted && connection.current === current) {
          const problem = directoryProblem(cause);
          if (typeof problem === "string") invalidation.current?.(problem);
        }
      }
    }
    async function refresh() {
      if (!acquired || signal.aborted || invalidated || exiting.current) return;
      const version = ++refreshVersion;
      const active = () =>
        !signal.aborted &&
        !invalidated &&
        !exiting.current &&
        version === refreshVersion;
      setLoading(true);
      try {
        await refreshOnline(active);
      } finally {
        if (active()) setLoading(false);
      }
    }
    async function refreshOnline(active: () => boolean) {
      if (!acquired) return;
      const current = acquired;
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort("network"), 15_000);
      try {
        await withAbortSignals(
          [signal, rosterOwner.signal, deadline.signal],
          (request) =>
            waitForActiveRead(request, current.refreshJoinedTeams(request)),
        );
      } catch (error) {
        const problem = directoryProblem(error);
        if (signal.aborted || invalidated || exiting.current) return;
        if (problem === "session") {
          withdraw();
          ended(acquired);
        } else if (problem === "unauthorized") {
          invalidation.current?.("unauthorized");
        } else if (active()) {
          if (problem.issue === "network" && !navigator.onLine)
            setNotice(initial ? "offline" : "noCache");
          else setNotice(problem);
        }
        return;
      } finally {
        clearTimeout(timer);
      }
      if (active()) {
        try {
          const published = await read(acquired, active);
          if (active() && published !== undefined) {
            initial = published;
            if (published === null)
              setNotice({ issue: "failed", code: "snapshot.unpublished" });
            else
              setNotice((previous) =>
                previous === "chooseFailed" ? previous : null,
              );
          }
        } catch (error) {
          if (active()) {
            const problem = directoryProblem(error);
            if (problem === "session" || problem === "unauthorized")
              invalidation.current?.(problem);
            else setNotice({ issue: "storage", code: problem.code });
          }
        }
      }
    }
    const reconnect = () => {
      void refresh();
    };
    window.addEventListener("online", reconnect);
    void load();
    return () => {
      window.removeEventListener("online", reconnect);
      invalidation.current = null;
      controller.abort();
      personalChecks.current = null;
      stopFormatting();
      bookmarkWrites.abort();
      readScope.current?.close();
      readScope.current = null;
      readVersion.current++;
      connection.current = null;
      responses.current?.discardPersonal();
      responses.current = null;
      if (acquired) void acquired.close().catch(() => {});
    };
  }, [
    serverUrl,
    userId,
    claimPreparedConnection,
    formattingVerifications,
    openConnection,
    reportRead,
    read,
    threadReads,
    bookmarkWrites,
  ]);

  async function runExit(
    mode: "server" | "device",
  ): Promise<"unconfirmed" | "cleanup" | undefined> {
    const current = connection.current;
    if (!current || exiting.current === "working") return;
    if (mode === "server" && exiting.current === "cleanup") return "cleanup";
    // Logout may revoke the credential before cleanup completes. Keep this
    // connection as the owner of cleanup even if a concurrent read sees a 401.
    exiting.current = "working";
    try {
      if (mode === "device") {
        await current.signOutOnDevice();
      } else {
        const result = await current.signOut();
        if (connection.current !== current) return;
        if (result.status === "unconfirmed") return "unconfirmed";
        if (result.status === "server_confirmed_local_removal_failed") {
          exiting.current = "cleanup";
          setCleanup({ confirmed: true, cause: result.cause });
          return "cleanup";
        }
      }
      if (connection.current === current) onSessionEnded(current);
    } catch (cause) {
      if (connection.current !== current) return;
      if (mode === "server") throw cause;
      exiting.current = "cleanup";
      setCleanup({ confirmed: cleanup?.confirmed ?? false, cause });
      return "cleanup";
    } finally {
      if (exiting.current === "working") exiting.current = null;
    }
  }

  async function choose(
    team: JoinedTeam,
    request?: TeamChoiceRequest,
  ): Promise<boolean> {
    const message = request?.kind === "message" ? request : undefined;
    const signal = message?.signal;
    const first = request?.kind === "first";
    const reportFailure =
      !first && request?.kind !== "workspace" && request?.kind !== "message";
    const current = connection.current;
    if (!current || (!signal && selection.current) || signal?.aborted)
      return false;
    if (!signal) {
      selection.current = true;
      setChoosing(true);
    }
    const choice = { id: team.id, name: team.displayName.trim() || team.name };
    let failure: FirstTeamSelection | null = null;
    if (first) setFirstChoice({ ...choice, kind: "saving" });
    try {
      return await enqueue(async () => {
        if (connection.current !== current || signal?.aborted) return false;
        readVersion.current++;
        const selected = message ? await current.readJoinedTeams() : null;
        if (connection.current !== current || signal?.aborted) return false;
        if (message) {
          if (
            !selected?.teams.some(({ id }) => id === team.id) ||
            (message.fromTeam && selected.selectedTeam !== message.fromTeam)
          )
            return false;
          if (
            message.channelId &&
            !(await current.selectSidebarChannel(team.id, message.channelId))
          )
            return false;
        }
        await prepareSavedAuthors(
          current,
          () => [userId],
          signal ?? current.lifetime,
        );
        if (connection.current !== current || signal?.aborted) return false;
        const accepted =
          selected?.selectedTeam === team.id ||
          (await (first
            ? atDirectoryStep("select", () => current.selectJoinedTeam(team.id))
            : current.selectJoinedTeam(team.id)));
        if (connection.current !== current) return false;
        if (signal?.aborted) {
          // The SQLite write can finish after a saved transition has been left.
          // Restore its prior selection before a newer queued action starts.
          if (accepted && message?.fromTeam && message.fromTeam !== team.id) {
            if (!(await current.selectJoinedTeam(message.fromTeam)))
              await read(current);
          }
          return false;
        }
        if (accepted) {
          // Resolve the previous navigation before the next queued write can run.
          request?.onAccepted();
          setDirectory((previous) => {
            const source = selected ?? previous;
            return source && { ...source, selectedTeam: team.id };
          });
          if (systemPost && needsTeam === systemPost && !signal)
            setNeedsTeam(null);
          setNotice((previous) =>
            previous === "chooseFailed" ? null : previous,
          );
        } else if (first) {
          failure = { ...choice, kind: "failed", unavailable: true };
        } else if (reportFailure) {
          setNotice("chooseFailed");
        }
        if (!accepted && !reportFailure && !first) return false;
        try {
          await read(current);
        } catch (cause) {
          if (connection.current === current && !signal?.aborted) {
            if (first) {
              const problem = directoryProblem(cause);
              if (typeof problem === "string") {
                sessionIssue(problem);
                return false;
              }
              setNotice({ issue: "storage", code: problem.code });
            } else setNotice("storage");
          }
        }
        return accepted;
      });
    } catch (cause) {
      if (connection.current !== current || signal?.aborted) return false;
      if (first) {
        const problem = directoryProblem(cause);
        if (typeof problem === "string") sessionIssue(problem);
        else failure = { ...choice, kind: "failed", code: problem.code };
      } else if (reportFailure) {
        setNotice("chooseFailed");
      }
      return false;
    } finally {
      if (!signal) {
        selection.current = false;
        if (connection.current === current) {
          setChoosing(false);
          if (first) setFirstChoice(failure);
        }
      }
    }
  }

  const {
    navigation: messages,
    dialog: messageDialog,
    captureTeamChange,
  } = useMessageNavigation(
    connection.current,
    directory,
    online,
    language,
    sessionIssue,
    enqueue,
    (team, signal, onAccepted, selection) =>
      choose(team, {
        kind: "message",
        signal,
        onAccepted,
        ...selection,
      }),
  );
  const inspectSystem = useEffectEvent(
    async (request: SystemPostRequest, signal: AbortSignal) => {
      try {
        const route = await resumeChannelsLink({
          status: "sign_in_required",
          target: request.target,
        });
        signal.throwIfAborted();
        if (!route) {
          request.stop("unavailable");
          return;
        }
        if (route.status !== "ready" || route.userId !== userId) {
          sessionIssue("session");
          return;
        }
        if (!request.matchesUser(userId)) {
          request.stop("paused");
          return;
        }
        const target = request.target;
        const owner = connection.current;
        if (!owner) return;
        if (request.pushSnapshot !== undefined) {
          const valid = await matchesAndroidPush(
            owner.rid,
            request.pushSnapshot,
          );
          signal.throwIfAborted();
          if (
            !valid ||
            owner !== connection.current ||
            owner.lifetime.aborted
          ) {
            request.stop("unavailable");
            return;
          }
        }
        const inspect = async (
          target: Extract<
            SystemPostRequest["target"],
            { kind: "conversation" }
          >,
          active?: AbortSignal,
        ) => {
          const ambiguous =
            target.identifier.length === 26 || target.identifier.length === 40;
          const team = ambiguous
            ? directory?.teams.find(({ name }) => name === target.team)
            : undefined;
          const sidebar = team ? await owner.readTeamSidebar(team.id) : null;
          active?.throwIfAborted();
          const knownRoom = sidebar?.data.channels.find(
            ({ name }) => name === target.identifier,
          );
          const kind = knownRoom?.kind;
          const known: KnownChannelName | undefined =
            kind === "O" || kind === "P" || kind === "D" || kind === "G"
              ? {
                  serverUrl,
                  userId,
                  team: target.team,
                  name: target.identifier,
                  ...(kind === "G" && { id: knownRoom?.id }),
                  kind,
                }
              : undefined;
          return inspectConversationTarget(owner, target, known, active);
        };
        await messages.open(
          target.kind === "conversation"
            ? async (active) => {
                const first = await inspect(target, active);
                if (
                  first.kind === "conversation-address" &&
                  !request.published
                ) {
                  const { address } = first;
                  return address.kind === "group-name"
                    ? groupConversationNavigation(
                        owner,
                        target.team,
                        address.name,
                        target.postId,
                        request.conversationScope,
                        address.id,
                      )
                    : directConversationNavigation(
                        owner,
                        userId,
                        target.team,
                        address,
                        target.postId,
                        request.conversationScope,
                        address.kind === "user-id"
                          ? address.channelId
                          : undefined,
                      );
                }
                let initial = true;
                return namedChannelNavigation(
                  owner,
                  target.postId,
                  (next) => {
                    if (!initial) return inspect(target, next);
                    initial = false;
                    return Promise.resolve(first);
                  },
                  request.conversationScope,
                );
              }
            : { kind: "post", id: target.postId },
          signal,
          {
            request,
            chooseTeam: () => {
              setNeedsTeam(request);
            },
          },
        );
      } catch {
        if (!signal.aborted) request.stop("failed");
      }
    },
  );
  const handle = directory ? connection.current : null;
  useEffect(() => {
    if (
      !systemPost ||
      needsTeam === systemPost ||
      !handle ||
      systemPost.target.serverUrl !== serverUrl
    )
      return;
    const local = new AbortController();
    const signal = AbortSignal.any([local.signal, systemPost.signal]);
    void inspectSystem(systemPost, signal);
    return () => local.abort();
  }, [systemPost, handle, serverUrl, needsTeam]);
  const openingActive = opening?.status === "waiting";
  useEffect(() => {
    if (!openingActive || !systemPost || handle) return;
    if (!online) systemPost.stop("paused", "offline");
    else if (!loading && notice) systemPost.stop("failed");
  }, [openingActive, systemPost, handle, online, loading, notice]);
  const teams = directory?.teams ?? [];
  const selected = teams.find((team) => team.id === directory?.selectedTeam);
  const hasWorkspace = selected && connection.current && !picker;
  const waitingForLink =
    opening &&
    !picker &&
    (!systemPost || messages.position?.system !== systemPost);
  const catalogOwner = connection.current;
  const catalogTeam = waitingForLink ? undefined : selected?.id;
  const [catalog, setCatalog] = useState<{
    owner: Connection;
    teamId: string;
    rows: AutocompleteCommand[] | null;
  } | null>(null);
  useEffect(() => {
    if (!catalogOwner || !catalogTeam) return;
    const owner = catalogOwner;
    const teamId = catalogTeam;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let readRevision = 0;
    function failed(error: unknown) {
      if (signal.aborted) return;
      const issue = directoryProblem(error);
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
    }
    async function read() {
      const revision = ++readRevision;
      let rows: AutocompleteCommand[] | null = null;
      try {
        rows = await owner.readStoredCommandCatalog(teamId);
      } catch (error) {
        if (revision === readRevision) failed(error);
      }
      if (!signal.aborted && revision === readRevision)
        setCatalog({ owner, teamId, rows });
    }
    void read();
    if (online)
      void owner.refreshCommandCatalog(teamId, signal).then(() => {
        if (!signal.aborted) return read();
      }, failed);
    return () => lifetime.abort();
  }, [catalogOwner, catalogTeam, online, sessionIssue]);
  useWorkspaceBack(
    Boolean(messageDialog && (!hasWorkspace || waitingForLink)),
    null,
  );
  if (waitingForLink) {
    return (
      <>
        <SignedLinkOpeningWindow
          language={language}
          siteName={siteName}
          opening={{
            ...opening,
            retry: () => {
              if (!handle) retry();
              opening.retry();
            },
          }}
        />
        {messageDialog}
      </>
    );
  }
  if (servers && deviceServers && addServer && !systemPost && !picker) {
    if (servers === "add") {
      return (
        <ServerSignIn
          language={language}
          connect={deviceServers.connect}
          onAccountChanged={deviceServers.changed}
          addFromPicker={addServer}
        />
      );
    }
    return (
      <SavedServerPicker
        language={language}
        currentUrl={serverUrl}
        currentName={siteName ?? ""}
        installations={addServer.installations}
        focusAdd={servers === "return"}
        backLabel={firstTeamText[language].backToTeamChoice}
        onChoose={deviceServers.select}
        onAdd={() => setServers("add")}
        onClose={() => {
          setRestoreOtherServer(true);
          setServers(null);
        }}
      />
    );
  }
  if (
    selected &&
    connection.current &&
    readScope.current &&
    personalChecks.current &&
    !picker
  ) {
    return (
      <ChannelEventTargetContext.Provider value={events}>
        <PrivateMessages value={responses.current}>
          <ComposerFormattingPreferences value={formatting.current}>
            <AccountDisplayLanguage value={displayLanguage}>
              {children({
                serverUrl,
                userId,
                team: selected,
                connection: connection.current,
                displayTimezone,
                commandCatalog:
                  catalog?.owner === connection.current &&
                  catalog.teamId === selected.id
                    ? catalog.rows
                    : null,
                bookmarkWrites,
                threadReads: readScope.current,
                online,
                policy,
                sessionIssue,
                exit: { cleanup, run: runExit },
                directoryNotice: notice,
                directoryCode,
                checkPersonalRead: personalChecks.current,
                teamChoice: {
                  teams: orderJoinedTeams(teams, language),
                  select: (team) =>
                    choose(team, {
                      kind: "workspace",
                      onAccepted: captureTeamChange(team.id),
                    }),
                  iconRevision,
                  refresh: async (signal, verifiedIcon) => {
                    const owner = connection.current;
                    if (!owner || signal.aborted) return false;
                    const active = () =>
                      !signal.aborted &&
                      !exiting.current &&
                      connection.current === owner;
                    const published = await owner.refreshJoinedTeams(signal);
                    return Boolean(
                      published &&
                        active() &&
                        (await read(
                          owner,
                          active,
                          verifiedIcon && {
                            ...verifiedIcon,
                            teamId: selected.id,
                          },
                        )),
                    );
                  },
                },
                messages,
                systemPost,
              })}
            </AccountDisplayLanguage>
          </ComposerFormattingPreferences>
        </PrivateMessages>
        {messageDialog}
      </ChannelEventTargetContext.Provider>
    );
  }
  if (!systemPost && !picker) {
    return (
      <FirstTeamChoice
        language={language}
        serverUrl={serverUrl}
        siteName={siteName}
        accountName={accountName}
        teams={orderJoinedTeams(teams, language)}
        loading={loading}
        hasDirectory={directory !== null}
        notice={notice}
        directoryCode={directoryCode}
        choice={firstChoice}
        reload={() => (retryRemoval.current ?? retry)()}
        otherServer={
          installations && installations.length > 1
            ? () => {
                setRestoreOtherServer(false);
                setServers("list");
              }
            : undefined
        }
        restoreOtherServer={restoreOtherServer}
        select={(team) =>
          void choose(team, {
            kind: "first",
            onAccepted: captureTeamChange(team.id),
          })
        }
      />
    );
  }
  return (
    <EntryWindow>
      <h1>{text.title}</h1>
      <p className="entry-address" dir="ltr">
        {serverUrl}
      </p>
      {teams.length > 0 && (!systemPost || needsTeam === systemPost) && (
        <ul className="entry-teams">
          {orderJoinedTeams(teams, language).map((team) => (
            <li key={team.id}>
              <button
                type="button"
                className="entry-team"
                ref={
                  team.id === directory?.selectedTeam
                    ? currentTeamButton
                    : undefined
                }
                aria-current={
                  team.id === directory?.selectedTeam ? "true" : undefined
                }
                aria-labelledby={`team-title-${team.id}`}
                aria-describedby={`team-slug-${team.id}`}
                disabled={choosing}
                onClick={() => void choose(team)}
              >
                <span aria-hidden="true" className="entry-team-initial">
                  {Array.from(team.displayName || team.name)[0]}
                </span>
                <span>
                  <strong id={`team-title-${team.id}`}>
                    {team.displayName || team.name}
                  </strong>
                  <small
                    id={`team-slug-${team.id}`}
                    dir="ltr"
                  >{`/${team.name}`}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {messageDialog}
      {directory && !teams.length && <p>{text.empty}</p>}
      {!notice && !directory && <p role="status">{text.loading}</p>}
      {notice && (
        <p role={notice === "offline" ? "status" : "alert"}>
          {text[notice]}
          {directoryCode && (
            <>
              {" "}
              <code dir="ltr">{directoryCode}</code>
            </>
          )}
        </p>
      )}
      {(notice || (directory && !teams.length)) && (
        <button
          type="button"
          className="entry-primary"
          onClick={() => (retryRemoval.current ?? retry)()}
        >
          {text.retry}
        </button>
      )}
      {systemPost && !linkNotice && (
        <button
          type="button"
          className="entry-secondary"
          onClick={systemPost.dismiss}
        >
          {entryText[language].declineLink}
        </button>
      )}
      {opening && linkNotice}
    </EntryWindow>
  );
}
