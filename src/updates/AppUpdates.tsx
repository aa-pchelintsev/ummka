import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { version } from "../../package.json";
import {
  isAndroid,
  targetPlatform,
  updatesFromGitHub,
  usesMacOSOverlay,
} from "../build-platform";
import { guardButtonActivation } from "../controls/button-activation";
import { openDialog, watchDialogs } from "../controls/open-dialog";
import {
  returnWindowFocus,
  useFocusOnRemoval,
} from "../controls/use-focus-on-removal";
import type { EntryLanguage } from "../entry/language";
import {
  checkUpdate,
  downloadUpdate,
  installAptUpdate,
  installedUpdate,
  installUpdate,
  nativeUpdateMenu,
  openInstallSettings,
  restartUpdate,
} from "./client";
import {
  type DebGuide,
  type DebPhase,
  debMessages,
  InstallationGuide,
  isDebPhase,
  usePackageLock,
} from "./deb";
import {
  setUpdateStatistics,
  sharesUpdateStatistics,
  statisticsConfigured,
} from "./telemetry";
import "./updates.css";

const words = {
  ru: {
    menu: "Проверить сейчас",
    area: "Обновления Ummka",
    current: `Установлена Ummka ${version}`,
    checking: "Проверяем обновления…",
    offer: (v: string) => `Доступна Ummka ${v}`,
    update: "Обновить",
    download: "Скачать",
    downloading: (v: string) => `Загружаем Ummka ${v}…`,
    ready: (v: string) => `Ummka ${v} загружена`,
    installed: (v: string) => `Ummka ${v} установлена`,
    restart: "Перезапустить",
    install: "Установить",
    applying: "Идёт установка…",
    restarting: "Запуск…",
    failedRestart: "Не удалось перезапустить Ummka",
    retryRestart: "Перезапустить ещё раз",
    moveApp:
      "Закройте Ummka, перенесите её в «Программы» через Finder и откройте снова",
    files: "Отправьте или удалите вложения из черновиков",
    editing: "Завершите правку сообщения",
    failedDraft: "Не удалось сохранить черновик",
    failedCheck: "Не удалось проверить обновления",
    failedDownload: "Не удалось скачать обновление",
    failedInstall: "Не удалось установить обновление",
    missingDownload: "Скачайте обновление ещё раз",
    retry: "Повторить",
    permission: "Разрешите установку из Ummka",
    settings: "Открыть настройки",
    hide: "Скрыть до следующей проверки",
  },
  en: {
    menu: "Check now",
    area: "Ummka updates",
    current: `Ummka ${version} is up to date`,
    checking: "Checking for updates…",
    offer: (v: string) => `Ummka ${v} is available`,
    update: "Update",
    download: "Download",
    downloading: (v: string) => `Downloading Ummka ${v}…`,
    ready: (v: string) => `Ummka ${v} downloaded`,
    installed: (v: string) => `Ummka ${v} installed`,
    restart: "Restart",
    install: "Install",
    applying: "Installing update…",
    restarting: "Restarting Ummka…",
    failedRestart: "Couldn’t restart Ummka",
    retryRestart: "Retry restart",
    moveApp: "Quit Ummka, move it to Applications in Finder, then reopen it",
    files: "Send or remove the attachments in your drafts",
    editing: "Finish editing the message",
    failedDraft: "Couldn’t save the draft",
    failedCheck: "Couldn’t check for updates",
    failedDownload: "Couldn’t download the update",
    failedInstall: "Couldn’t install the update",
    missingDownload: "Download the update again",
    retry: "Retry",
    permission: "Allow installs from Ummka",
    settings: "Open settings",
    hide: "Hide until the next check",
  },
};
type Phase =
  | "checking"
  | "current"
  | "offer"
  | "moveApp"
  | "downloading"
  | "ready"
  | "installed"
  | DebPhase
  | "deb-github"
  | "deb-downloading"
  | "opening"
  | "applying"
  | "files"
  | "editing"
  | "failedDraft"
  | "failedCheck"
  | "failedDownload"
  | "missingDownload"
  | "failedInstall"
  | "failedRestart"
  | "permission";
export type SaveUpdateDrafts = () => Promise<"editing" | "files" | "ready">;
type CheckSource = "card" | "settings" | "automatic";
type Notice = {
  text: string;
  action?: string;
  guide?: DebGuide;
  run?: (saveDrafts?: SaveUpdateDrafts) => void;
};
type StatisticsSetting = {
  enabled: boolean;
  status: "idle" | "saving" | "failed";
};
const Updates = createContext<{
  statistics: StatisticsSetting;
  saveStatistics: (enabled: boolean) => Promise<void>;
  check: (source: CheckSource) => void;
  runInSettings: (
    action: NonNullable<Notice["run"]>,
    saveDrafts?: SaveUpdateDrafts,
  ) => void;
  dismiss: () => void;
  notice: Notice | null;
  settingsNotice: Notice | null;
  settingsRef: (section: HTMLElement | null) => void;
  deb: boolean;
  appImageInstalled: boolean;
  refreshing: boolean;
  installing: boolean;
  checkDisabled: boolean;
  foreground: boolean;
  offeredVersion?: string;
  language: EntryLanguage;
} | null>(null);

export function UpdateSettings({
  language,
  saveDrafts,
}: {
  language: EntryLanguage;
  saveDrafts?: SaveUpdateDrafts;
}) {
  const update = useContext(Updates);
  const ru = language === "ru";
  const notice = update?.settingsNotice;
  const checkButton = useRef<HTMLButtonElement>(null);
  const actionRef = useFocusOnRemoval(checkButton);
  return (
    <section
      ref={update?.settingsRef}
      className="settings-group settings-updates"
    >
      <h3>{ru ? "Версия и обновления" : "Version and updates"}</h3>
      <p>
        {targetPlatform === "linux"
          ? ru
            ? "Запущенная версия"
            : "Running version"
          : ru
            ? "Установленная версия"
            : "Installed version"}{" "}
        · Ummka {version}
      </p>
      {update && (
        <>
          <p>
            {ru
              ? "Ummka проверяет обновления при запуске и раз в сутки."
              : "Ummka checks at startup and once a day."}
          </p>
          <p role="status">
            {notice?.text}
            {notice?.guide && (
              <InstallationGuide
                language={language}
                state={notice.guide}
                actionRef={actionRef}
              />
            )}
          </p>
          <button
            type="button"
            className="form-action"
            ref={checkButton}
            onKeyDown={(event) => guardButtonActivation(event)}
            disabled={update.checkDisabled}
            onClick={() => update.check("settings")}
          >
            {words[language].menu}
          </button>
          {notice?.action && (
            <div className="settings-update-actions">
              <button
                type="button"
                className="form-action"
                ref={actionRef}
                onKeyDown={(event) => guardButtonActivation(event, !notice.run)}
                aria-disabled={update.refreshing || !notice.run || undefined}
                onClick={() => {
                  if (!update.refreshing && notice.run)
                    update.runInSettings(notice.run, saveDrafts);
                }}
              >
                {notice.action}
              </button>
            </div>
          )}
          {statisticsConfigured && (
            <>
              <label
                className="settings-check"
                data-disabled={
                  update.statistics.status === "saving" || undefined
                }
              >
                <input
                  type="checkbox"
                  checked={update.statistics.enabled}
                  aria-disabled={
                    update.statistics.status === "saving" || undefined
                  }
                  onChange={(event) => {
                    if (update.statistics.status !== "saving")
                      void update.saveStatistics(event.currentTarget.checked);
                  }}
                />{" "}
                {ru
                  ? "Отправлять аналитику использования приложения"
                  : "Share app usage analytics"}
              </label>
              <p>
                {ru
                  ? "Статистика по версиям приложения и операционным системам. Данные аккаунта и переписка не отправляются."
                  : "Usage statistics by app version and operating system. Account details and conversations are never sent."}
              </p>
              {update.statistics.status === "failed" && (
                <p role="alert">
                  {ru
                    ? "Не удалось сохранить настройку."
                    : "Could not save this setting."}
                </p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
export function useInstallingUpdate() {
  return useContext(Updates)?.installing ?? false;
}
function preventInteraction(event: {
  key?: string;
  preventDefault(): void;
  stopPropagation(): void;
}) {
  if (event.key === "Tab") return;
  event.preventDefault();
  event.stopPropagation();
}

export function useUpdateInteractionLock() {
  const installing = useInstallingUpdate();
  return installing
    ? {
        inert: true,
        onClickCapture: preventInteraction,
        onPointerDownCapture: preventInteraction,
        onContextMenuCapture: preventInteraction,
        onKeyDownCapture: preventInteraction,
      }
    : {};
}
export function EntryUpdateNotice() {
  return targetPlatform === "linux" ? <UpdateNotice entry /> : null;
}

const ignoreDialogs = () => () => {};

export function UpdateNotice({
  entry = false,
  searchLayout,
  saveDrafts,
  anchor,
}: {
  entry?: boolean;
  searchLayout?: "screen" | "anchored";
  saveDrafts?: SaveUpdateDrafts;
  anchor?: string;
}) {
  const update = useContext(Updates);
  const check = entry ? undefined : update?.check;
  const language = update?.language;
  useEffect(() => {
    if (usesMacOSOverlay && check)
      return nativeUpdateMenu(language === "ru", () => void check("card"));
  }, [language, check]);
  const surface = useRef<HTMLElement>(null);
  const foreground = update?.foreground === true;
  const followDialogs = foreground || (!entry && update?.appImageInstalled);
  const dialog = useSyncExternalStore(
    followDialogs ? watchDialogs : ignoreDialogs,
    () => (followDialogs ? openDialog() : null),
  );
  const menuDialog = foreground ? dialog : null;
  const [overlapsDrawer, setOverlapsDrawer] = useState(false);
  const foregroundOverlay = Boolean(menuDialog || (foreground && searchLayout));
  const covered =
    !foregroundOverlay &&
    (searchLayout === "screen" ||
      (searchLayout === "anchored" && Boolean(anchor) && overlapsDrawer));
  // Expose an empty live region for a paint after a dialog or search
  // stops covering the workspace, then publish the retained result.
  const deferred = Boolean(
    (dialog && !foreground) || (covered && update?.appImageInstalled),
  );
  const result = entry && !update?.appImageInstalled ? null : update?.notice;
  const [regionReady, setRegionReady] = useState(!result);
  useEffect(() => {
    if (deferred) {
      setRegionReady(false);
      return;
    }
    if (regionReady) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setRegionReady(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [deferred, regionReady]);
  // Keep the hidden card measurable so resizing an anchored drawer can
  // reveal it without closing search. Keep its text out of the live region.
  const measuring = deferred && covered && searchLayout === "anchored";
  const notice = (regionReady && !deferred) || measuring ? result : null;
  const showing = Boolean(notice);
  useLayoutEffect(() => {
    const card = surface.current;
    const frame = card?.closest<HTMLElement>(".channels-frame");
    if (!card || !frame || !showing || foregroundOverlay) return;
    const panes = frame.querySelector<HTMLElement>(".channels-panes");
    if (!panes) return;
    const drawer =
      searchLayout === "anchored" && anchor
        ? frame.querySelector<HTMLElement>(".search-drawer-layer")
        : null;
    let content: HTMLElement | null = null;
    const measure = () => {
      if (content) {
        card.style.setProperty(
          "--update-room",
          `${Math.max(0, content.clientWidth - (anchor ? 16 : 18))}px`,
        );
        if (!anchor) return;
        const rect = content.getBoundingClientRect();
        const outer = frame.getBoundingClientRect();
        // A pane can be sliding into view. Its layout position already points to its destination.
        let left = 8;
        let node: HTMLElement = content;
        while (node !== frame) {
          left += node.offsetLeft;
          const parent = node.offsetParent;
          if (!(parent instanceof HTMLElement)) break;
          left += parent.clientLeft;
          node = parent;
        }
        card.style.setProperty("--update-left", `${left}px`);
        card.style.setProperty(
          "--update-anchor",
          `${rect.top - outer.top + 8}px`,
        );
        card.style.setProperty("--update-height", `${card.offsetHeight}px`);
        card.setAttribute("data-positioned", "");
        if (drawer) {
          const offer = card.getBoundingClientRect();
          const results = drawer.getBoundingClientRect();
          setOverlapsDrawer(
            offer.left < results.right &&
              results.left < offer.right &&
              offer.top < results.bottom &&
              results.top < offer.bottom,
          );
        }
      }
    };
    let pendingFrame = 0;
    const size = new ResizeObserver(() => {
      cancelAnimationFrame(pendingFrame);
      pendingFrame = requestAnimationFrame(measure);
    });
    const layout = new MutationObserver(() => bind());
    const bind = () => {
      size.disconnect();
      layout.disconnect();
      size.observe(card);
      content = panes.querySelector<HTMLElement>(
        anchor ?? ".channels-sidebar > .channels-pane-body",
      );
      if (content) size.observe(content);
      if (anchor) {
        size.observe(frame);
        card.style.removeProperty("--update-anchor");
        card.removeAttribute("data-positioned");
        // Details panes can mount lazily or replace a retained, hidden panel.
        layout.observe(panes, { childList: true });
        // The drawer can move when the sidebar or thread is resized.
        if (drawer)
          layout.observe(drawer, {
            attributes: true,
            attributeFilter: ["style"],
          });
        for (const pane of panes.children) {
          layout.observe(pane, {
            childList: true,
            attributes: true,
            attributeFilter: ["hidden"],
          });
        }
        const bar = frame.querySelector(".channels-bar");
        if (bar) size.observe(bar);
      }
      measure();
    };
    bind();
    return () => {
      cancelAnimationFrame(pendingFrame);
      layout.disconnect();
      size.disconnect();
      card.style.removeProperty("--update-anchor");
      card.removeAttribute("data-positioned");
    };
  }, [showing, anchor, searchLayout, foregroundOverlay]);
  const previousFocus = useRef<HTMLElement | null>(null);
  const controlsRef = useCallback((controls: HTMLSpanElement | null) => {
    const strip = controls?.closest("section");
    if (!strip) return;
    return () => {
      const previous = previousFocus.current;
      previousFocus.current = null;
      if (!strip.contains(document.activeElement)) return;
      returnWindowFocus(previous, strip.parentElement);
    };
  }, []);
  const close = useRef<HTMLButtonElement>(null);
  const actionRef = useFocusOnRemoval(close);
  if (!update) return null;
  const w = words[update.language];
  const card = (
    <section
      ref={surface}
      inert={covered || undefined}
      aria-hidden={covered || undefined}
      style={covered ? { visibility: "hidden" } : undefined}
      onFocusCapture={(event) => {
        const from = event.relatedTarget;
        if (
          from instanceof HTMLElement &&
          from !== document.body &&
          !event.currentTarget.contains(from)
        ) {
          previousFocus.current = from;
        }
      }}
      data-deb={update.deb || undefined}
      className={notice ? "app-update-card" : "app-update-idle"}
      data-foreground-overlay={foregroundOverlay || undefined}
      data-reading-overlay={
        (!foregroundOverlay && Boolean(anchor)) || undefined
      }
      aria-label={notice ? w.area : undefined}
    >
      <div
        className="update-card-body"
        data-action={Boolean(notice?.action) || undefined}
      >
        {measuring && <p aria-hidden="true">{notice?.text}</p>}
        <p role="status" hidden={measuring}>
          {notice && update.offeredVersion ? (
            <>
              {update.language === "ru" && (
                <span className="update-visually-hidden">Доступна </span>
              )}
              {`Ummka ${update.offeredVersion}`}
              {update.language === "en" && (
                <span className="update-visually-hidden"> is available</span>
              )}
            </>
          ) : (
            !measuring && notice?.text
          )}
          {!measuring && notice?.guide && (
            <InstallationGuide
              language={update.language}
              state={notice.guide}
              actionRef={actionRef}
            />
          )}
        </p>
        {notice && (
          <span className="update-card-actions" ref={controlsRef}>
            {notice.action && (
              <button
                type="button"
                ref={actionRef}
                onKeyDown={(event) => guardButtonActivation(event, !notice.run)}
                aria-disabled={!notice.run || undefined}
                onClick={() => notice.run?.(saveDrafts)}
              >
                <span>{notice.action}</span>
              </button>
            )}
            <button
              ref={close}
              className="update-dismiss"
              onKeyDown={(event) =>
                guardButtonActivation(event, update.installing)
              }
              aria-disabled={update.installing || undefined}
              type="button"
              aria-label={w.hide}
              data-tooltip={w.hide}
              onClick={update.dismiss}
            >
              ×
            </button>
          </span>
        )}
      </div>
    </section>
  );
  return menuDialog ? createPortal(card, menuDialog) : card;
}
export function AppUpdates({
  language,
  children,
}: {
  language: EntryLanguage;
  children: ReactNode;
}) {
  if (
    !updatesFromGitHub ||
    !(usesMacOSOverlay || isAndroid || targetPlatform === "linux")
  )
    return children;
  return <UpdateProvider language={language}>{children}</UpdateProvider>;
}
const day = 24 * 60 * 60 * 1000;
function UpdateProvider({
  language,
  children,
}: {
  language: EntryLanguage;
  children: ReactNode;
}) {
  const linux = !isAndroid && !usesMacOSOverlay;
  const [statistics, setStatistics] = useState<StatisticsSetting>(() => ({
    enabled: sharesUpdateStatistics(),
    status: "idle",
  }));
  async function saveStatistics(enabled: boolean) {
    setStatistics((previous) => ({ ...previous, status: "saving" }));
    try {
      await setUpdateStatistics(enabled);
      setStatistics({ enabled, status: "idle" });
    } catch {
      setStatistics((previous) => ({ ...previous, status: "failed" }));
    }
  }
  const [versionOffered, setVersionOffered] = useState("");
  const [phase, setPhase] = useState<Phase | null>("checking");
  const [cardSource, setCardSource] = useState<CheckSource | null>(null);
  const [settingsSection, setSettingsSection] = useState<HTMLElement | null>(
    null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  const downloaded = useRef(false);
  const appImage = useRef(false);
  const apt = useRef(false);
  const pendingCheck = useRef<CheckSource | null>(null);
  const dismissed = useRef(false);
  const last = useRef(0);
  const installing = phase === "applying";
  const deb = linux && apt.current;
  const debPending =
    phase === "deb-authorizing" ||
    phase === "deb-checking" ||
    phase === "deb-downloading" ||
    phase === "deb-installing" ||
    phase === "deb-verifying" ||
    phase === "deb-busy";
  const debRecoveryVersion =
    deb &&
    phase !== "deb-archive-offline" &&
    (isDebPhase(phase) || phase === "failedInstall")
      ? versionOffered
      : null;
  usePackageLock(phase === "deb-busy", setPhase);
  useLayoutEffect(() => {
    if (!installing) return;
    // The update card sits outside the inert workspace. Its keys must not navigate underneath it.
    function keepWorkspacePosition(event: KeyboardEvent) {
      if (event.key === "Tab") return;
      event.stopImmediatePropagation();
      if (event.key === "Escape") event.preventDefault();
    }
    window.addEventListener("keydown", keepWorkspacePosition, true);
    return () =>
      window.removeEventListener("keydown", keepWorkspacePosition, true);
  }, [installing]);
  const [restartVersion, setRestartVersion] = useState("");
  const refreshInstalled = useCallback(async () => {
    if (!linux || busy.current || document.hidden) return;
    const installed = await installedUpdate().catch(() => undefined);
    if (
      busy.current ||
      installed === undefined ||
      restartVersion === (installed ?? "")
    )
      return;
    setRestartVersion(installed ?? "");
    if (!installed) {
      // The package was rolled back outside the app.
      setPhase(downloaded.current ? "ready" : null);
      last.current = 0;
      return;
    }
    setPhase("installed");
    if (!dismissed.current) setCardSource("automatic");
  }, [linux, restartVersion]);
  useEffect(() => {
    if (phase === "deb-free") void refreshInstalled();
  }, [phase, refreshInstalled]);
  const installLinux = useCallback(async (version: string) => {
    await installUpdate(version);
    if (appImage.current) {
      setRestartVersion(version);
      setPhase("installed");
    } else {
      setPhase("ready");
    }
  }, []);
  const downloadOffer = useCallback(
    async (version: string) => {
      setPhase("downloading");
      try {
        if (!downloaded.current) await downloadUpdate(version);
        downloaded.current = true;
        if (appImage.current) await installLinux(version);
        else setPhase("ready");
      } catch (error) {
        if (linux && !appImage.current && error === "deb-changed") return true;
        if (linux && isDebPhase(error)) setPhase(error);
        else setPhase(downloaded.current ? "failedInstall" : "failedDownload");
      }
      return false;
    },
    [installLinux, linux],
  );
  const check = useCallback(
    async (source: CheckSource, github = false) => {
      if (debPending) return;
      const manual = source !== "automatic";
      function showResult(origin: CheckSource | null) {
        setCardSource(dismissed.current ? null : origin);
      }
      if (manual) {
        if (pendingCheck.current) {
          pendingCheck.current = source;
          setPhase((current) =>
            current === "downloading" ? current : "checking",
          );
        }
        dismissed.current = false;
        showResult(source);
      }
      if (busy.current) return;
      if (!manual) dismissed.current = false;
      last.current = Date.now();
      if (restartVersion) {
        setPhase("installed");
        showResult(source);
        return;
      }
      if (downloaded.current && !linux) {
        showResult(source);
        return;
      }
      busy.current = true;
      pendingCheck.current = source;
      if (manual) setPhase("checking");
      setRefreshing(true);
      try {
        if (linux) {
          const installed = await installedUpdate();
          if (installed) {
            setRestartVersion(installed);
            setPhase("installed");
            showResult(pendingCheck.current);
            return;
          }
        }
        const result = github
          ? await checkUpdate("manual", true)
          : await checkUpdate(manual ? "manual" : "automatic");
        // Preserve recovery for the same version. The host rejects a changed digest.
        if (
          pendingCheck.current === "automatic" &&
          result &&
          result.apt &&
          result.version === debRecoveryVersion
        ) {
          showResult("automatic");
          return;
        }
        downloaded.current = result?.downloaded ?? false;
        setVersionOffered(result?.version ?? "");
        apt.current = linux && result?.apt === true && !result.appImage;
        appImage.current = linux && !!result?.appImage;
        if (appImage.current && result) {
          await downloadOffer(result.version);
          showResult(pendingCheck.current);
          return;
        }
        if (github && result?.apt) setPhase("deb-github");
        else if (result?.readOnlyVolume) setPhase("moveApp");
        else
          setPhase(
            result ? (result.downloaded ? "ready" : "offer") : "current",
          );
        showResult(
          result || pendingCheck.current !== "automatic"
            ? pendingCheck.current
            : null,
        );
      } catch (error) {
        if (linux && typeof error === "string" && error.startsWith("deb-")) {
          // A check can switch away from GitHub while a verified DEB is
          // still in memory. An APT failure must not offer that installer.
          downloaded.current = false;
          apt.current = true;
          setVersionOffered("");
          const fallback = error === "deb-changed" ? "failedCheck" : "deb-apt";
          setPhase(isDebPhase(error) ? error : fallback);
          showResult(pendingCheck.current);
        } else if (pendingCheck.current !== "automatic") {
          setPhase("failedCheck");
          showResult(pendingCheck.current);
        } else {
          setPhase((previous) =>
            previous === "current" || previous === "checking" ? null : previous,
          );
        }
      } finally {
        pendingCheck.current = null;
        busy.current = false;
        setRefreshing(false);
      }
    },
    [debPending, debRecoveryVersion, downloadOffer, linux, restartVersion],
  );
  useEffect(() => {
    if (!linux) return;
    const refresh = () => void refreshInstalled();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, phase === "ready" ? 5000 : 60000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [linux, phase, refreshInstalled]);
  useEffect(() => {
    const tick = () => {
      if (!document.hidden && Date.now() - last.current >= day)
        void check("automatic");
    };
    tick();
    const timer = window.setInterval(tick, 60000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [check]);
  const dismiss = () => {
    if (phase === "applying") return;
    dismissed.current = true;
    setCardSource(null);
  };
  const recheckOffer = () => {
    downloaded.current = false;
    setVersionOffered("");
    void check(dismissed.current ? "settings" : "card");
  };
  const download = async () => {
    if (!versionOffered || busy.current) return;
    busy.current = true;
    let changed = false;
    try {
      changed = await downloadOffer(versionOffered);
    } finally {
      busy.current = false;
    }
    if (changed) recheckOffer();
  };
  const install = async (saveDrafts?: SaveUpdateDrafts) => {
    if ((!versionOffered && !restartVersion) || busy.current) return;
    busy.current = true;
    if (linux && !restartVersion) {
      const github = phase === "deb-github" || phase === "deb-archive-offline";
      setPhase(deb ? "deb-authorizing" : "opening");
      let changed = false;
      try {
        if (deb) {
          const installed = await installAptUpdate(
            versionOffered,
            (stage) => setPhase(`deb-${stage}` as const),
            github,
          );
          setRestartVersion(installed);
          setPhase("installed");
        } else {
          await installLinux(versionOffered);
        }
      } catch (error) {
        // A reserve attempt is a one-off. Retry starts with APT again.
        if (github) setVersionOffered("");
        if (error === "deb-changed") changed = true;
        else if (isDebPhase(error)) setPhase(error);
        else setPhase(deb ? "deb-unknown" : "failedInstall");
      } finally {
        busy.current = false;
        if (!changed && !deb && !appImage.current) void refreshInstalled();
      }
      // Never install a replacement version without a fresh user decision.
      if (changed) recheckOffer();
      return;
    }
    setPhase("applying");
    try {
      if (phase === "permission") {
        const { allowed } = await openInstallSettings();
        setPhase(allowed ? "ready" : "permission");
      } else {
        try {
          const drafts = await saveDrafts?.();
          if (drafts && drafts !== "ready") {
            setPhase(drafts);
            return;
          }
        } catch {
          setPhase("failedDraft");
          return;
        }
        if (linux) {
          await restartUpdate(restartVersion);
          return;
        }
        const status = await installUpdate(versionOffered);
        if (status === "missingDownload") downloaded.current = false;
        if (status === "installer") setPhase("ready");
        else if (status !== "restarting") setPhase(status);
      }
    } catch {
      setPhase(linux ? "failedRestart" : "failedInstall");
    } finally {
      busy.current = false;
    }
  };
  const w = words[language];
  function notice(surface: "card" | "settings"): Notice | null {
    const fromGitHub =
      language === "ru" ? "Обновить с GitHub" : "Update from GitHub";
    if (phase === "deb-github") {
      const text =
        language === "ru"
          ? `На GitHub доступна Ummka ${versionOffered}`
          : `Ummka ${versionOffered} is available on GitHub`;
      return { text, action: fromGitHub, run: install };
    }
    if (isDebPhase(phase)) {
      const text = debMessages[phase][language].replace(
        "{version}",
        versionOffered,
      );
      const retry = deb && versionOffered ? install : () => void check(surface);
      switch (phase) {
        case "deb-index-offline":
          return {
            text,
            action: language === "ru" ? "Проверить на GitHub" : "Check GitHub",
            run: () => void check(surface, true),
          };
        case "deb-archive-offline":
          return { text, action: fromGitHub, run: install };
        case "deb-authorizing":
        case "deb-checking":
        case "deb-installing":
        case "deb-verifying":
          return { text, action: w.update };
        case "deb-cancelled":
          if (!versionOffered && surface === "settings") return { text };
          return {
            text,
            action: versionOffered ? w.update : w.menu,
            run: retry,
          };
        case "deb-unconfigured":
          return { text, guide: "connect" };
        case "deb-held":
          return { text, guide: "recover" };
        case "deb-invalid":
        case "deb-identity":
        case "deb-permissions":
        case "deb-unknown":
          return surface === "card"
            ? {
                text,
                action: w.menu,
                run: () => void check(surface),
                guide: "recover",
              }
            : { text, guide: "recover" };
        case "deb-busy":
          return { text, action: w.retry };
        case "deb-free":
          return { text, action: w.retry, run: retry };
        default:
          return { text, action: w.retry, run: retry, guide: "recover" };
      }
    }
    switch (phase) {
      case null:
        return null;
      case "deb-downloading":
        return { text: w.downloading(versionOffered), action: w.update };
      case "offer":
        if (deb)
          return {
            text: w.offer(versionOffered),
            action: w.update,
            run: install,
          };
        return {
          text: w.offer(versionOffered),
          action: w.download,
          run: download,
        };
      case "downloading":
        return { text: w.downloading(versionOffered), action: w.download };
      case "applying":
        return {
          text: linux ? w.restarting : w.applying,
          action: isAndroid ? w.install : w.restart,
        };
      case "editing":
      case "files":
        return { text: w[phase], action: w.retry, run: install };
      case "failedDraft":
        return { text: w.failedDraft, action: w.retry, run: install };
      case "installed":
        return {
          text: w.installed(restartVersion),
          action: w.restart,
          run: install,
        };
      case "opening":
        return {
          text: w.ready(versionOffered),
          action: w.install,
        };
      case "ready":
        return {
          text: w.ready(versionOffered),
          action: isAndroid || linux ? w.install : w.restart,
          run: install,
        };
      case "permission":
        return { text: w.permission, action: w.settings, run: install };
      case "failedCheck":
        if (linux && downloaded.current) {
          return {
            text: `${w.failedCheck}. ${w.ready(versionOffered)}`,
            action: appImage.current ? w.retry : w.install,
            run: install,
          };
        }
        return {
          text: w.failedCheck,
          action: w.retry,
          run:
            appImage.current && versionOffered
              ? download
              : () => void check(surface),
        };
      case "failedDownload":
        return {
          text: w.failedDownload,
          action: w.retry,
          run: download,
        };
      case "missingDownload":
        return {
          text: w.missingDownload,
          action: w.download,
          run: download,
        };
      case "failedRestart":
        return { text: w.failedRestart, action: w.retryRestart, run: install };
      case "failedInstall":
        return { text: w.failedInstall, action: w.retry, run: install };
      default:
        return { text: w[phase] };
    }
  }
  const settingsNotice = notice("settings");
  const appImageInstalled = appImage.current && Boolean(restartVersion);
  // Keep one visible status when switching between Settings and the workspace.
  const showCard = appImageInstalled
    ? !settingsSection
    : cardSource !== "settings" && !(deb && settingsSection);
  const currentNotice = cardSource && showCard ? notice("card") : null;
  if (currentNotice && refreshing) currentNotice.run = undefined;
  return (
    <Updates.Provider
      value={{
        statistics,
        saveStatistics,
        check,
        runInSettings(action, saveDrafts) {
          const announce = deb && !restartVersion;
          dismissed.current = !announce;
          setCardSource(announce ? "automatic" : "settings");
          action(saveDrafts);
        },
        dismiss,
        installing,
        checkDisabled:
          installing ||
          debPending ||
          (deb && phase === "checking" && refreshing),
        notice: currentNotice,
        settingsNotice,
        settingsRef: setSettingsSection,
        appImageInstalled,
        deb,
        refreshing,
        foreground: cardSource === "card",
        offeredVersion:
          currentNotice && phase === "offer" ? versionOffered : undefined,
        language,
      }}
    >
      {children}
    </Updates.Provider>
  );
}
