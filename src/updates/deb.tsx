import { type RefCallback, useEffect, useState } from "react";
import { guardButtonActivation } from "../controls/button-activation";
import type { EntryLanguage } from "../entry/language";
import { openExternalPostLink } from "../mattermost/external-post-link";
import { debInstallerBusy } from "./client";

export const debMessages = {
  "deb-index-offline": {
    ru: "Сервер APT недоступен.",
    en: "Can’t reach the APT repository.",
  },
  "deb-archive-offline": {
    ru: "APT не смог скачать Ummka {version}.",
    en: "APT couldn’t download Ummka {version}.",
  },
  "deb-invalid": {
    ru: "Не удалось проверить подпись. Обновление остановлено.",
    en: "Signature verification failed. Update stopped.",
  },
  "deb-identity": {
    ru: "Источник или версия пакета не совпадают. Обновление остановлено.",
    en: "Package source or version mismatch. Update stopped.",
  },
  "deb-permissions": {
    ru: "Попросите администратора проверить права доступа к файлам и папкам APT.",
    en: "Ask an administrator to check permissions on APT files and folders.",
  },
  "deb-unknown": {
    ru: "Не удалось подтвердить установку. Проверьте версию в системе.",
    en: "Couldn’t confirm installation. Check the installed version.",
  },
  "deb-authorization": {
    ru: "Не удалось получить права. Обновите Ummka через терминал или повторите попытку.",
    en: "Couldn’t get permission. Update Ummka in a terminal or try again.",
  },
  "deb-dependencies": {
    ru: "Не хватает нужных версий системных пакетов. Обновите систему.",
    en: "Required packages are missing. Update your system.",
  },
  "deb-space": {
    ru: "Освободите место на диске и повторите попытку.",
    en: "Free up disk space and try again.",
  },
  "deb-network": {
    ru: "Не удалось скачать пакеты. Проверьте подключение к интернету.",
    en: "Couldn’t download packages. Check your internet connection.",
  },
  "deb-missing": {
    ru: "Пакет не найден. Обновите списки пакетов в APT.",
    en: "Package not found. Refresh the APT package lists.",
  },
  "deb-interrupted": {
    ru: "Предыдущая установка прервалась. Завершите настройку пакетов.",
    en: "A previous installation was interrupted. Finish configuring packages.",
  },
  "deb-conflict": {
    ru: "Для обновления потребуется удалить пакеты или понизить их версии.",
    en: "This update would remove or downgrade packages.",
  },
  "deb-wait": {
    ru: "Менеджер пакетов занят. Повторите попытку позже.",
    en: "The package manager is busy. Try again later.",
  },
  "deb-apt": {
    ru: "APT не смог обновить Ummka. Проверьте причину в терминале.",
    en: "APT couldn’t update Ummka. Check the error in a terminal.",
  },
  "deb-held": {
    ru: "Обновления Ummka заблокированы в APT.",
    en: "Ummka is on hold in APT.",
  },
  "deb-unconfigured": {
    ru: "Настройка APT для Ummka не завершена.",
    en: "Ummka’s APT setup is incomplete.",
  },
  "deb-busy": {
    ru: "Другая программа обновляет пакеты. Дождитесь её завершения.",
    en: "Another app is updating packages. Wait for it to finish.",
  },
  "deb-free": {
    ru: "Теперь можно повторить обновление.",
    en: "You can retry the update now.",
  },
  "deb-cancelled": {
    ru: "Обновление отменено",
    en: "Update cancelled",
  },
  "deb-authorizing": {
    ru: "Подтвердите обновление в системном окне",
    en: "Confirm the update in the system dialog",
  },
  "deb-checking": {
    ru: "Проверяем пакеты…",
    en: "Checking packages…",
  },
  "deb-installing": {
    ru: "Устанавливаем обновление…",
    en: "Installing update…",
  },
  "deb-verifying": {
    ru: "Проверяем установку…",
    en: "Verifying installation…",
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

export type DebGuide = "connect" | "recover";

export function InstallationGuide({
  language,
  state,
  actionRef,
}: {
  language: EntryLanguage;
  state: DebGuide;
  actionRef: RefCallback<HTMLElement>;
}) {
  const [failed, setFailed] = useState(false);
  const ru = language === "ru";
  const guide =
    "https://github.com/muxx/ummka/blob/master/docs/linux.md#" +
    (state === "connect" ? "get-updates" : "troubleshoot-apt");
  const label =
    state === "connect"
      ? ru
        ? "Как подключить APT"
        : "How to set up APT"
      : ru
        ? "Инструкция по обновлению"
        : "Update instructions";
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
        {label}
      </a>
      {failed && (
        <span role="alert">
          <br />
          {ru
            ? "Не удалось открыть браузер. Попробуйте ещё раз."
            : "Couldn’t open the browser. Try again."}
        </span>
      )}
    </>
  );
}
