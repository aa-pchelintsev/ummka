import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { targetPlatform } from "./build-platform";
import { ChannelsWorkspace } from "./channels/ChannelsWorkspace";
import { PublishedLinkNavigation } from "./channels/PublishedPostLink";
import { DesktopStatus } from "./desktop/DesktopStatus";
import { AccountTeamWindow } from "./entry/AccountTeamWindow";
import {
  type AccountDisplayLanguages,
  createAccountDisplayLanguages,
} from "./entry/account-display-language.ts";
import {
  type AccountVerifications,
  createAccountVerifications,
} from "./entry/account-verifications.ts";
import { EntryWindow } from "./entry/EntryWindow";
import { type EntryLanguage, entryText } from "./entry/language";
import { ServerSignIn } from "./entry/ServerSignIn";
import type { SignedInPresentation } from "./entry/SignInMethods";
import { deviceStorageIssue, sessionText } from "./entry/session-text";
import { useSystemPermalink } from "./entry/use-system-permalink";
import { accountEventConnections } from "./mattermost/account-event-connections";
import {
  desktopNotifications,
  type RegisterNotificationReading,
} from "./mattermost/desktop-notifications.ts";
import { getDeviceLaunchContext } from "./mattermost/device-launch";
import { linuxNotificationCenter } from "./mattermost/linux-notifications.ts";
import { macNotificationCenter } from "./mattermost/mac-notifications.ts";
import { openAccountRestConnection } from "./mattermost/native-rest";
import {
  createThreadReadCoordination,
  type ThreadReadCoordination,
} from "./mattermost/thread-read-coordination";
import { AppUpdates } from "./updates/AppUpdates";

type DeviceLaunch = Awaited<ReturnType<typeof getDeviceLaunchContext>>;
type Launch =
  | Exclude<DeviceLaunch, { status: "ready" }>
  | (Extract<DeviceLaunch, { status: "ready" }> & {
      claimConnection: ReturnType<typeof prepareAccountConnection>["claim"];
      verifications: AccountVerifications;
    });

type AccountConnections = ReturnType<typeof accountEventConnections>;

function prepareAccountConnection(
  serverUrl: string,
  userId: string,
  accounts: AccountConnections | null,
) {
  const pending = (accounts?.acquire ?? openAccountRestConnection)(
    serverUrl,
    userId,
  );
  let unclaimed = true;
  // The result can arrive before the route is ready to handle a rejection.
  void pending.catch(() => {});
  return {
    claim() {
      if (!unclaimed) throw new Error("Account preparation already consumed");
      unclaimed = false;
      return pending;
    },
    discard() {
      if (!unclaimed) return;
      unclaimed = false;
      void pending.then((connection) => connection.close()).catch(() => {});
    },
  };
}

export function App({ language: deviceLanguage }: { language: EntryLanguage }) {
  const [accountLanguage, setAccountLanguage] = useState<EntryLanguage>();
  const language = accountLanguage ?? deviceLanguage;
  useLayoutEffect(() => {
    document.documentElement.lang = language;
    if (targetPlatform === "darwin" && isTauri())
      void invoke("set_zoom_menu_language", {
        russian: language === "ru",
      }).catch(console.error);
  }, [language]);
  const [notifications] = useState(() =>
    targetPlatform === "darwin"
      ? desktopNotifications(language, macNotificationCenter)
      : targetPlatform === "linux"
        ? desktopNotifications(language, linuxNotificationCenter)
        : null,
  );
  const [accounts] = useState(
    () => notifications && accountEventConnections(notifications.listener),
  );
  useEffect(() => () => accounts?.close(), [accounts]);
  useEffect(() => {
    if (!notifications) return;
    const owner = new AbortController();
    void notifications.reconcileRecipients(owner.signal).catch(() => {
      if (!owner.signal.aborted)
        console.warn(
          "Could not verify the owners of delivered desktop notifications",
        );
    });
    window.addEventListener("focus", notifications.windowFocused);
    return () => {
      owner.abort();
      window.removeEventListener("focus", notifications.windowFocused);
    };
  }, [notifications]);
  const [threadReads] = useState(createThreadReadCoordination);
  const [displayLanguages] = useState(createAccountDisplayLanguages);
  const [accountVerifications] = useState(createAccountVerifications);
  useEffect(() => () => displayLanguages.close(), [displayLanguages]);
  const [entry, setEntry] = useState<{
    attempt: number;
    signedIn?: SignedInPresentation;
  }>({ attempt: 0 });
  const reopen = useCallback(
    (signedIn?: SignedInPresentation) => {
      if (signedIn?.sessionReplaced)
        accountVerifications.retire(signedIn.serverUrl);
      setEntry(({ attempt }) => ({ attempt: attempt + 1, signedIn }));
    },
    [accountVerifications],
  );
  const recheckPrepared = useCallback(() => {
    setEntry((current) =>
      current === entry
        ? {
            attempt: current.attempt + 1,
            signedIn: current.signedIn && {
              ...current.signedIn,
              restored: undefined,
            },
          }
        : current,
    );
  }, [entry]);
  const inbox = useSystemPermalink(language, reopen);
  return (
    <DesktopStatus notifications={notifications} language={language}>
      <AppUpdates language={language}>
        <EntryRoute
          accounts={accounts}
          registerReading={notifications?.registerReading}
          key={entry.attempt}
          language={language}
          onDisplayLanguageChanged={setAccountLanguage}
          reopen={reopen}
          recheckPrepared={recheckPrepared}
          inbox={inbox}
          signedIn={entry.signedIn}
          threadReads={threadReads}
          displayLanguages={displayLanguages}
          accountVerifications={accountVerifications}
        />
      </AppUpdates>
    </DesktopStatus>
  );
}
function EntryRoute({
  accounts,
  registerReading,
  language,
  onDisplayLanguageChanged,
  reopen,
  recheckPrepared,
  inbox,
  signedIn,
  threadReads,
  displayLanguages,
  accountVerifications,
}: {
  accounts: AccountConnections | null;
  registerReading?: RegisterNotificationReading;
  language: EntryLanguage;
  onDisplayLanguageChanged: (locale: EntryLanguage | undefined) => void;
  reopen: (signedIn?: SignedInPresentation) => void;
  recheckPrepared: () => void;
  inbox: ReturnType<typeof useSystemPermalink>;
  signedIn?: SignedInPresentation;
  threadReads: ThreadReadCoordination;
  displayLanguages: AccountDisplayLanguages;
  accountVerifications: ReturnType<typeof createAccountVerifications>;
}) {
  const [requestAtStart] = useState(inbox.request);
  const [preparingServer, setPreparingServer] = useState<string | null>();
  const [prepared, setPrepared] = useState<{
    launch: Launch | ReturnType<typeof deviceStorageIssue>;
    routed: boolean;
  }>();
  useEffect(() => {
    let active = true;
    let preparation: ReturnType<typeof prepareAccountConnection> | undefined;
    const selected = (serverUrl: string | null, installations: string[]) => {
      if (active) {
        accounts?.reconcile(installations, serverUrl);
        setPreparingServer(serverUrl);
      }
    };
    // Continue already read and matched this exact account. Consume the same result
    // so a later device selection cannot substitute a different workspace.
    const restored = signedIn?.restored;
    if (restored) selected(restored.serverUrl, restored.installations);
    (restored
      ? Promise.resolve(restored)
      : getDeviceLaunchContext(selected)
    ).then(
      (result) => {
        if (!active) return;
        if (result.status === "ready") {
          preparation = prepareAccountConnection(
            result.serverUrl,
            result.userId,
            accounts,
          );
          setPrepared({
            launch: {
              ...result,
              claimConnection: preparation.claim,
              verifications: accountVerifications.bind(
                result.serverUrl,
                result.userId,
              ),
            },
            routed: false,
          });
        } else {
          if (result.status === "sign_in_required") {
            displayLanguages.retire(result.serverUrl);
            accountVerifications.retire(result.serverUrl);
          }
          setPrepared({ launch: result, routed: false });
        }
      },
      (error) => {
        if (active) {
          setPrepared({ launch: deviceStorageIssue(error), routed: false });
        }
      },
    );
    return () => {
      active = false;
      preparation?.discard();
    };
  }, [accounts, displayLanguages, signedIn, accountVerifications]);
  useEffect(() => {
    if (!inbox.ready || prepared?.routed) return;
    const launch = prepared?.launch;
    const link = inbox.request;
    // A preparation begun after this request already read the current selection.
    if (link && link !== requestAtStart) {
      const selected =
        launch === undefined || typeof launch === "string"
          ? preparingServer
          : "serverUrl" in launch
            ? launch.serverUrl
            : null;
      const anotherInstallation =
        selected !== undefined && selected !== link.target.serverUrl;
      const differentSavedUser =
        link.expectedUserId !== undefined &&
        launch !== undefined &&
        typeof launch !== "string" &&
        (launch.status !== "ready" || launch.userId !== link.expectedUserId);
      if (
        typeof launch === "string" ||
        anotherInstallation ||
        differentSavedUser
      ) {
        recheckPrepared();
        return;
      }
    }
    if (launch !== undefined) setPrepared({ launch, routed: true });
  }, [
    inbox.ready,
    inbox.request,
    prepared,
    preparingServer,
    recheckPrepared,
    requestAtStart,
  ]);
  const launch = prepared?.routed ? prepared.launch : "reading";
  useEffect(() => {
    if (typeof launch === "object" && launch.status === "sign_in_required")
      accounts?.signedOut(launch.serverUrl);
  }, [accounts, launch]);
  const text = sessionText[language];
  const address =
    typeof launch === "object" && "serverUrl" in launch
      ? launch.serverUrl
      : null;
  const links = useMemo(
    () =>
      address
        ? {
            serverUrl: address,
            open: inbox.openPost,
            openBookmark: inbox.openBookmark,
          }
        : null,
    [address, inbox.openPost, inbox.openBookmark],
  );
  if (!inbox.ready)
    return (
      <>
        <EntryWindow>
          <p role="status">{text.opening}</p>
        </EntryWindow>
        {inbox.notice(false, { blockingStartup: true })}
      </>
    );
  if (typeof launch === "object" && launch.status !== "ready") {
    return (
      <ServerSignIn
        connect={inbox.connect}
        language={language}
        savedServer={
          launch.status === "sign_in_required" ? launch.serverUrl : undefined
        }
        link={inbox.request}
        linkResult={inbox.entryResult}
        noticeForServer={(visibleServer) =>
          inbox.notice(true, { visibleServer })
        }
        installations={
          inbox.installations ??
          (launch.status === "sign_in_required"
            ? launch.installations
            : undefined)
        }
        selectSaved={inbox.selectSaved}
        onAccountChanged={reopen}
      />
    );
  }
  const request =
    inbox.request?.target.serverUrl === address ? inbox.request : undefined;
  const opening =
    typeof launch === "object" &&
    launch.status === "ready" &&
    inbox.opening?.serverUrl === launch.serverUrl
      ? inbox.opening
      : undefined;
  const notice =
    launch === "reading" && inbox.entryResult
      ? null
      : inbox.notice(false, {
          visibleServer: address,
          visibleUser: typeof launch === "object" ? launch.userId : undefined,
          savedServers:
            typeof launch === "object" ? launch.installations : undefined,
          blockingStartup: launch === "reading",
        });
  function screen() {
    if (launch === "reading")
      return (
        <EntryWindow>
          <p role="status">{text.opening}</p>
        </EntryWindow>
      );
    if (typeof launch === "string")
      return (
        <EntryWindow>
          <p role="alert">{text[launch]}</p>
          <button
            className="entry-primary"
            type="button"
            onClick={() => reopen()}
          >
            {text.retry}
          </button>
          {inbox.request && !notice && (
            <button
              type="button"
              className="entry-secondary"
              onClick={inbox.request.dismiss}
            >
              {entryText[language].declineLink}
            </button>
          )}
        </EntryWindow>
      );
    if (launch.status === "ready") {
      const identity =
        signedIn?.serverUrl === launch.serverUrl &&
        signedIn.userId === launch.userId
          ? signedIn
          : undefined;
      return (
        <PublishedLinkNavigation.Provider value={links}>
          <AccountTeamWindow
            serverUrl={launch.serverUrl}
            userId={launch.userId}
            openConnection={accounts?.acquire}
            registerReading={registerReading}
            claimPreparedConnection={launch.claimConnection}
            formattingVerifications={launch.verifications.formatting}
            language={language}
            onDisplayLanguageChanged={onDisplayLanguageChanged}
            threadReads={threadReads}
            displayLanguages={displayLanguages}
            onSessionEnded={(connection) => {
              displayLanguages.retire(launch.serverUrl, launch.userId);
              accountVerifications.retire(launch.serverUrl, launch.userId);
              if (connection)
                accounts?.retire(launch.serverUrl, connection.rid);
              reopen();
            }}
            systemPost={request}
            opening={opening}
            linkNotice={notice}
            siteName={identity?.siteName}
            deviceServers={{
              installations: launch.installations,
              select: inbox.selectSaved,
              restore: inbox.restoreSaved,
              connect: inbox.connect,
              changed: reopen,
            }}
          >
            {(workspace) => (
              <ChannelsWorkspace
                key={JSON.stringify([
                  workspace.connection.rid,
                  workspace.team.id,
                ])}
                workspace={workspace}
                desktopServers={{
                  installations: launch.installations,
                  select: inbox.selectSaved,
                }}
                teamVerifications={launch.verifications.teams}
                language={language}
              />
            )}
          </AccountTeamWindow>
        </PublishedLinkNavigation.Provider>
      );
    }
  }
  return (
    <>
      {screen()}
      {opening ? null : notice}
    </>
  );
}
