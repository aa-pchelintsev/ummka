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
  change: (icon: boolean) => void;
  error: boolean;
} | null>(null);
const iconKey = "ummka.desktop.icon";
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
  const [icon, setIcon] = useState(() => {
    try {
      return localStorage.getItem(iconKey) !== "false";
    } catch {
      return null;
    }
  });
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState(icon === null);
  const writes = useRef(Promise.resolve());
  useEffect(() => observe(setUnread), [observe]);
  useEffect(() => {
    if (targetPlatform !== "linux") return;
    const subscription = listen<boolean>(
      "ummka-status-available",
      ({ payload }) => setAvailable(payload),
    );
    return () => {
      void subscription.then((stop) => stop());
    };
  }, []);
  useEffect(() => {
    let current = true;
    writes.current = writes.current.then(async () => {
      if (!current) return;
      try {
        const shown = await invoke<boolean>("sync_desktop_status", {
          status: icon ? desktopStatus(language, unread, servers) : null,
        });
        if (current) setAvailable(shown);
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
  }, [icon, language, unread, servers]);
  return (
    <Registration.Provider value={setServers}>
      <Settings.Provider
        value={{
          icon: icon === true,
          available,
          error,
          change(value) {
            try {
              localStorage.setItem(iconKey, String(value));
              setError(false);
              setIcon(value);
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
  if (!options) return null;
  const ru = language === "ru";
  const mac = targetPlatform === "darwin";
  return (
    <section className="settings-group">
      <h4>{ru ? "Запуск и окно" : "Startup and window"}</h4>
      <label className="settings-check">
        <input
          type="checkbox"
          checked={options.icon}
          onChange={(event) => options.change(event.target.checked)}
        />
        {mac
          ? ru
            ? "Значок в строке меню"
            : "Show icon in menu bar"
          : ru
            ? "Значок на панели"
            : "Show icon in system tray"}
      </label>
      {options.error ? (
        <p role="alert">
          {ru ? "Не удалось применить настройки." : "Could not apply settings."}
        </p>
      ) : options.icon && !mac && !options.available ? (
        <p className="settings-note">
          {ru
            ? "Панель не показывает значки приложений."
            : "The desktop panel does not display application icons."}
        </p>
      ) : null}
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
  const pending = useRef(false);
  const act = useEffectEvent(async (action: string, signal: AbortSignal) => {
    if (
      !access ||
      signal.aborted ||
      pending.current ||
      document.querySelector("dialog[open]")
    )
      return;
    if (action === "settings") return settings();
    if (!action.startsWith("server:")) return;
    const url = action.slice("server:".length);
    if (url === current || !access.installations.includes(url)) return;
    pending.current = true;
    try {
      const result = await saveDrafts();
      if (signal.aborted) return;
      if (result !== "ready") setProblem(result);
      else if (!document.querySelector("dialog[open]"))
        await access.select(url);
    } catch {
      if (!signal.aborted) setProblem("failed");
    } finally {
      pending.current = false;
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
