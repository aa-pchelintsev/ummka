import { targetPlatform } from "../build-platform";

export function deviceStorageIssue(error: unknown) {
  return targetPlatform === "linux" &&
    error === "credential_storage_unavailable"
    ? "keyring"
    : "storage";
}

export const sessionText = {
  en: {
    opening: "Opening Ummka…",
    keyring:
      "Check that your desktop keyring is running and unlocked, then try again. On Debian or Ubuntu, GNOME Keyring is available in the gnome-keyring package.",
    storage: "Couldn’t read or save this device’s account data.",
    retry: "Try again",
    waiting: "Continue in your browser",
    resetAccountChanged:
      "The selected account changed. Check the server and choose a sign-in method.",
    resetVerify: "Couldn’t verify this sign-in with Mattermost. Sign in again.",
    resetLocked: "Unlock the system password store and sign in again.",
    resetStorage: "Couldn’t check your local history. Try signing in again.",
    resetCleanup:
      "Couldn’t finish the reset. Local drafts and downloaded attachments may already have been deleted. Sign in again.",
    resetRevoke:
      "The server hasn’t confirmed that the temporary session was closed.",
    cancel: "Cancel sign-in",
    cancelling: "Finishing sign-in…",
    unsupported: "This device has no browser that supports secure sign-in.",
    invalidSiteUrl:
      "GitLab sign-in is unavailable. Ask your administrator to check the Mattermost Site URL. It must match the server address in Ummka.",
    insecureConnection:
      "Ask your administrator to check that Mattermost and the sign-in provider both use HTTPS with a certificate trusted on this computer.",
    unavailable: "Couldn’t open the system browser. Try again.",
    busy: "Another sign-in is in progress.",
    exchange: "Couldn’t verify the sign-in with Mattermost. Try again.",
    notSaved:
      "Couldn’t save your sign-in on this device. The new server session was closed.",
    unconfirmed:
      "Couldn’t save your sign-in. Mattermost hasn’t confirmed that the new server session was closed.",
  },
  ru: {
    opening: "Открываем Ummka…",
    keyring:
      "Проверьте, что служба хранения паролей запущена и связка ключей разблокирована, затем повторите вход. В Debian и Ubuntu GNOME Keyring доступен в пакете gnome-keyring.",
    storage:
      "Не удалось прочитать или сохранить данные аккаунта на устройстве.",
    retry: "Повторить",
    waiting: "Продолжите вход в браузере",
    resetAccountChanged:
      "Выбранный аккаунт изменился. Проверьте сервер и выберите способ входа.",
    resetVerify: "Не удалось проверить вход на сервере. Войдите снова.",
    resetLocked: "Разблокируйте системное хранилище паролей и войдите снова.",
    resetStorage:
      "Не удалось проверить локальную историю. Попробуйте войти снова.",
    resetCleanup:
      "Не удалось завершить очистку. Локальные черновики и скачанные вложения уже могли удалиться. Войдите снова.",
    resetRevoke: "Сервер не подтвердил завершение временного сеанса.",
    cancel: "Отменить вход",
    cancelling: "Завершаем вход…",
    unsupported: "На устройстве нет браузера с поддержкой защищённого входа.",
    invalidSiteUrl:
      "Вход через GitLab недоступен. Попросите администратора проверить Site URL в Mattermost. Он должен совпадать с адресом сервера в Ummka.",
    insecureConnection:
      "Попросите администратора проверить HTTPS на Mattermost и у провайдера входа. Для обоих сайтов нужны сертификаты, которым доверяет этот компьютер.",
    unavailable: "Не удалось открыть системный браузер. Попробуйте ещё раз.",
    busy: "Другой вход уже выполняется.",
    exchange:
      "Не удалось подтвердить вход на сервере Mattermost. Попробуйте ещё раз.",
    notSaved:
      "Не удалось сохранить вход на устройстве. Новая сессия на сервере завершена.",
    unconfirmed:
      "Не удалось сохранить вход. Сервер не подтвердил завершение новой сессии.",
  },
} as const;
