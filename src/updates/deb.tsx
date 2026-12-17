import { type RefCallback, useEffect, useState } from "react";
import { guardButtonActivation } from "../controls/button-activation";
import type { EntryLanguage } from "../entry/language";
import { openExternalPostLink } from "../mattermost/external-post-link";
import { debInstallerBusy } from "./client";

export const debMessages = {
  "deb-cancelled": { ru: "Установка отменена", en: "Installation cancelled" },
  "deb-authorization": {
    ru: "Не удалось получить права на установку.",
    en: "Couldn’t authorize installation.",
  },
  "deb-busy": {
    ru: "Сейчас с пакетами работает другая программа. Когда она закончит, кнопка «Повторить» станет доступна.",
    en: "Another app is managing packages. Retry will be available when it finishes.",
  },
  "deb-free": {
    ru: "Менеджер пакетов освободился. Нажмите «Повторить», чтобы установить Ummka.",
    en: "The package manager is available. Select Retry to install Ummka.",
  },
  "deb-wait": {
    ru: "Другая программа заняла менеджер пакетов. Дождитесь завершения установки или обновления системы и нажмите «Повторить».",
    en: "The package manager is busy. Wait for any installations or system updates to finish, then select Retry.",
  },
  "deb-dependencies": {
    ru: "Для установки Ummka не хватает нужных версий системных пакетов. Обновите систему и повторите попытку.",
    en: "Ummka needs different versions of system packages. Update your system and retry.",
  },
  "deb-space": {
    ru: "На диске не хватает места для установки Ummka. Освободите место и повторите попытку.",
    en: "There isn’t enough disk space to install Ummka. Free up space and retry.",
  },
  "deb-network": {
    ru: "Не удалось скачать системные пакеты. Проверьте подключение к интернету и повторите попытку.",
    en: "Couldn’t download system packages. Check your internet connection and retry.",
  },
  "deb-missing": {
    ru: "Сервер не нашёл нужный системный пакет. Обновите список пакетов в менеджере обновлений и нажмите «Повторить установку».",
    en: "The server couldn’t find a required package. Refresh the package list in your update manager, then select Retry installation.",
  },
  "deb-interrupted": {
    ru: "Предыдущая установка прервалась. Завершите настройку пакетов по инструкции. Затем нажмите «Повторить установку».",
    en: "A previous installation was interrupted. Follow the instructions to finish configuring packages, then select Retry installation.",
  },
  "deb-conflict": {
    ru: "Установка потребует удаления пакетов или перехода на более старые версии. Обновите систему и повторите попытку.",
    en: "Installing Ummka would remove or downgrade packages. Update your system and retry.",
  },
  "deb-apt": {
    ru: "APT не смог установить Ummka. Откройте инструкцию по ручной установке, чтобы увидеть причину ошибки в терминале.",
    en: "APT couldn’t install Ummka. Follow the manual installation steps to see the error in the terminal.",
  },
  "deb-invalid": {
    ru: "Подпись файла не прошла проверку ключом Ummka. Файл мог повредиться. Скачайте обновление заново.",
    en: "The file’s signature didn’t match Ummka’s key. The file may be damaged. Download the update again.",
  },
  "deb-identity": {
    ru: "Пакет не соответствует выпуску Ummka. Установка остановлена. Проверьте обновления позже.",
    en: "The package doesn’t match this Ummka release. Installation stopped. Check for updates later.",
  },
};

export type DebPhase = keyof typeof debMessages;
const debPhases = new Set(Object.keys(debMessages));

export function isDebPhase(value: unknown): value is DebPhase {
  return typeof value === "string" && debPhases.has(value);
}

// Only poll after APT reports a lock. A successful check enables Retry;
// it never starts another privileged operation.
export function usePackageLock(
  waiting: boolean,
  resume: (phase: DebPhase) => void,
) {
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let checking = false;
    let timer: number | undefined;
    async function check() {
      window.clearTimeout(timer);
      if (checking || document.hidden) return;
      checking = true;
      const busy = await debInstallerBusy().catch(() => null);
      checking = false;
      if (stopped) return;
      if (busy) timer = window.setTimeout(check, 2500);
      else resume(busy === false ? "deb-free" : "deb-wait");
    }
    void check();
    document.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [waiting, resume]);
}

const guide =
  "https://github.com/muxx/ummka/blob/master/docs/linux.md#install-or-update";

export type DebSaveState = "idle" | "saving" | "saved" | "failed";

export function InstallationGuide({
  language,
  state,
  actionRef,
}: {
  language: EntryLanguage;
  state: DebSaveState;
  actionRef: RefCallback<HTMLElement>;
}) {
  const [failed, setFailed] = useState(false);
  const ru = language === "ru";
  return (
    <>
      <br />
      <a
        href={guide}
        ref={actionRef}
        className="update-guide"
        onKeyDown={(event) => guardButtonActivation(event)}
        onClick={(event) => {
          event.preventDefault();
          setFailed(false);
          void openExternalPostLink(guide).catch(() => setFailed(true));
        }}
      >
        {ru
          ? "Инструкция по ручной установке"
          : "Manual installation instructions"}
      </a>
      {failed && (
        <span role="alert">
          <br />
          {ru
            ? "Не удалось открыть браузер. Попробуйте ещё раз."
            : "Couldn’t open the browser. Try again."}
        </span>
      )}
      {state === "failed" && (
        <>
          <br />
          {ru
            ? "Не удалось сохранить пакет. Выберите другую папку и попробуйте ещё раз."
            : "Couldn’t save the package. Choose another folder and try again."}
        </>
      )}
    </>
  );
}

export function SaveDebButton({
  language,
  settings,
  actionRef,
  disabled,
  save,
}: {
  language: EntryLanguage;
  settings?: boolean;
  actionRef: RefCallback<HTMLElement>;
  disabled: boolean;
  save: () => void;
}) {
  return (
    <button
      type="button"
      ref={actionRef}
      onKeyDown={(event) => guardButtonActivation(event, disabled)}
      className={settings ? "form-action" : undefined}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : save}
    >
      <span>{language === "ru" ? "Сохранить .deb…" : "Save .deb…"}</span>
    </button>
  );
}
