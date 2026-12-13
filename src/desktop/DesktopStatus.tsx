import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { targetPlatform } from "../build-platform";
import { PromptDialog, useModalDialog } from "../controls/WindowDialog";
import type { EntryLanguage } from "../entry/language";
import type { desktopNotifications } from "../mattermost/desktop-notifications";
import type { DesktopUnread } from "../mattermost/desktop-unread";
import { desktopStatus, type Servers } from "./status";

const Registration = createContext<((servers?: Servers) => void) | null>(null);
const Settings = createContext<{
  icon: boolean;
  available: boolean;
  background: boolean;
  change: (name: "icon" | "background", enabled: boolean) => void;
  error: boolean;
} | null>(null);
function readPreferences() {
  try {
    return {
      icon: localStorage.getItem("ummka.desktop.icon") !== "false",
      background: localStorage.getItem("ummka.desktop.background") !== "false",
    };
  } catch {
    return null;
  }
}
type Props = {
  notifications: Pick<
    ReturnType<typeof desktopNotifications>,
    "observeUnread"
  > | null;
  language: EntryLanguage;
  children: ReactNode;
};

export function DesktopStatus({ notifications, children, language }: Props) {
  return notifications && isTauri() ? (
    <StatusHost language={language} observe={notifications.observeUnread}>
      {children}
    </StatusHost>
  ) : (
    children
  );
}

function StatusHost({
  language,
  observe,
  children,
}: Omit<Props, "notifications"> & {
  observe: NonNullable<Props["notifications"]>["observeUnread"];
}) {
  const [unread, setUnread] = useState<ReadonlyMap<string, DesktopUnread>>(
    new Map(),
  );
  const [servers, setServers] = useState<Servers>();
  const [preferences, setPreferences] = useState(readPreferences);
  const icon = preferences?.icon === true;
  const background = preferences?.background === true;
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState(preferences === null);
  const writes = useRef(Promise.resolve());
  const panelChanges = useRef(0);
  useEffect(() => observe(setUnread), [observe]);
  useEffect(() => {
    if (targetPlatform !== "linux") return;
    const subscription = listen<boolean>(
      "ummka-status-available",
      ({ payload }) => {
        panelChanges.current++;
        setAvailable(payload);
      },
    );
    // Observe the first registration even when it finishes before invoke returns.
    writes.current = subscription.then(
      () => {},
      () => setError(true),
    );
    return () => {
      void subscription.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, []);
  useEffect(() => {
    let current = true;
    writes.current = writes.current.then(async () => {
      if (!current) return;
      try {
        const before = panelChanges.current;
        const shown = await invoke<boolean>("sync_desktop_status", {
          background,
          status: icon ? desktopStatus(language, unread, servers) : null,
        });
        if (current && before === panelChanges.current) setAvailable(shown);
      } catch {
        if (current) {
          setError(true);
          setAvailable(false);
        }
      }
    });
    return () => {
      current = false;
    };
  }, [icon, background, language, unread, servers]);
  return (
    <Registration.Provider value={setServers}>
      <Settings.Provider
        value={{
          icon,
          background,
          available,
          error,
          change(name, value) {
            try {
              localStorage.setItem("ummka.desktop." + name, String(value));
              setError(false);
              setPreferences({ icon, background, [name]: value });
            } catch {
              setError(true);
            }
          },
        }}
      >
        {children}
      </Settings.Provider>
    </Registration.Provider>
  );
}

export function DesktopStatusSettings({
  language,
}: {
  language: EntryLanguage;
}) {
  const options = useContext(Settings);
  const hint = useId();
  if (!options) return null;
  const ru = language === "ru";
  const mac = targetPlatform === "darwin";
  const canHide = mac || (options.icon && options.available);
  const shortcut = mac ? "⌘Q" : "Ctrl+Q";
  return (
    <section className="settings-group">
      <h4>{ru ? "Запуск и окно" : "Startup and window"}</h4>
      <label className="settings-check">
        <input
          type="checkbox"
          checked={options.icon}
          onChange={(event) => options.change("icon", event.target.checked)}
        />
        {mac
          ? ru
            ? "Значок в строке меню"
            : "Show icon in menu bar"
          : ru
            ? "Значок на панели"
            : "Show icon in system tray"}
      </label>
      <label className="settings-check" data-disabled={!canHide || undefined}>
        <input
          type="checkbox"
          checked={canHide && options.background}
          disabled={!canHide}
          aria-describedby={hint}
          onChange={(event) =>
            options.change("background", event.target.checked)
          }
        />
        <span>
          {ru
            ? "Оставлять Ummka работать после закрытия окна"
            : "Keep Ummka running when the window is closed"}
          <small id={hint}>
            {canHide
              ? ru
                ? `Уведомления продолжат приходить. Чтобы завершить Ummka, нажмите ${shortcut}.`
                : `You’ll keep receiving notifications. Press ${shortcut} to quit Ummka.`
              : options.icon
                ? ru
                  ? "Панель не показывает значки приложений. При закрытии окна Ummka завершит работу."
                  : "This desktop does not show tray icons. Closing the window will quit Ummka."
                : ru
                  ? "Сначала включите значок на панели."
                  : "Turn on the system tray icon first."}
          </small>
        </span>
      </label>
      {options.error && (
        <p role="alert">
          {ru ? "Не удалось применить настройки." : "Could not apply settings."}
        </p>
      )}
    </section>
  );
}

type Access = {
  installations: readonly string[];
  select: (server: string) => Promise<void>;
};
type Problem = "editing" | "files" | "failed";
export function WorkspaceStatus({
  access,
  current,
  language,
  settings,
  saveDrafts,
}: {
  access?: Access;
  current: string;
  language: EntryLanguage;
  settings: () => void;
  saveDrafts: () => Promise<"editing" | "files" | "ready">;
}) {
  const publish = useContext(Registration);
  const installations = access?.installations;
  const [problem, setProblem] = useState<Problem>();
  const act = useEffectEvent(async (action: string, signal: AbortSignal) => {
    if (
      !access ||
      signal.aborted ||
      document.body.inert ||
      document.querySelector("dialog[open]")
    )
      return;
    if (action === "settings") return settings();
    if (!action.startsWith("server:")) return;
    const url = action.slice("server:".length);
    if (url === current || !access.installations.includes(url)) return;
    // A native menu doesn't block WebView input. The composer, its portals
    // and inline editors all belong to the outgoing document until reopen.
    const focused = document.activeElement;
    document.body.inert = true;
    // A document shortcut can open a modal outside the inert subtree.
    const blockShortcut = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", blockShortcut, true);
    const release = () => {
      window.removeEventListener("keydown", blockShortcut, true);
      document.body.inert = false;
    };
    signal.addEventListener("abort", release, { once: true });
    let switching = false;
    try {
      const result = await saveDrafts();
      if (signal.aborted) return;
      if (result !== "ready") setProblem(result);
      else if (!document.querySelector("dialog[open]")) {
        await access.select(url);
        // selectSaved schedules a remount. Keep the guard until layout cleanup.
        switching = true;
      }
    } catch {
      if (!signal.aborted) setProblem("failed");
    } finally {
      if (!switching && !signal.aborted) {
        signal.removeEventListener("abort", release);
        release();
        // Let the modal capture the draft field as its return target.
        if (focused instanceof HTMLElement && focused.isConnected)
          focused.focus({ preventScroll: true });
      }
    }
  });
  useLayoutEffect(() => {
    if (!publish || !installations) return;
    const owner = new AbortController();
    const subscription = listen<string>(
      "ummka-status-action",
      ({ payload }) => void act(payload, owner.signal),
    );
    void subscription.then(() => {
      if (!owner.signal.aborted) publish({ installations, current });
    });
    return () => {
      owner.abort();
      publish();
      void subscription.then((remove) => remove());
    };
  }, [publish, current, installations]);
  return problem ? (
    <SwitchProblem
      problem={problem}
      language={language}
      close={() => setProblem(undefined)}
    />
  ) : null;
}

function SwitchProblem({
  problem,
  language,
  close,
}: {
  problem: Problem;
  language: EntryLanguage;
  close: () => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, button);
  const ru = language === "ru";
  const messages = ru
    ? {
        editing: "Завершите редактирование сообщения.",
        files: "Отправьте или удалите вложения из черновиков.",
        failed: "Попробуйте ещё раз.",
      }
    : {
        editing: "Finish editing the message.",
        files: "Send or remove the attachments in your drafts.",
        failed: "Try again.",
      };
  return (
    <PromptDialog
      ref={dialog}
      presentation="alert"
      className="directory-join-dialog"
      aria-labelledby={title}
      heading={
        <h2 id={title}>
          {ru ? "Не удалось сменить сервер" : "Could not switch servers"}
        </h2>
      }
      onCancel={close}
      action={
        <button
          ref={button}
          type="button"
          className="form-action"
          onClick={close}
        >
          {ru ? "Понятно" : "OK"}
        </button>
      }
    >
      <p>{messages[problem]}</p>
    </PromptDialog>
  );
}
