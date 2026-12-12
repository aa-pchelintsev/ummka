export const entryText = {
  en: {
    title: "Connect your Mattermost server",
    lead: "Enter the address you use in your browser.",
    address: "Server address",
    hint: "Include the path if Mattermost runs in a subdirectory.",
    go: "Continue",
    busy: "Checking…",
    back: "Change server address",
    linkTitle: "Sign in to open the message",
    linkLead:
      "This link points to this server. The message will open after you sign in.",
    linkCancelledTitle: "Sign-in canceled",
    linkCancelled: "The message will still open when you sign in.",
    declineLink: "Don’t open this link",
    gitlabWindowHint:
      "In the separate GitLab window, use your password and a code from your authenticator app. Passkeys and hardware security keys are unavailable in this window.",
    gitlabWindowWaiting: "Continue in the GitLab window",
    gitlabWindowUnavailable:
      "Couldn’t complete sign-in in the GitLab window. Try again.",
    browserMethod: "Opens the system browser",
    linuxBrowserMethod: "Not yet available in Ummka for Linux",
    linuxBrowserOnly:
      "This server only allows browser sign-in. Ummka for Linux doesn’t support it yet.",
    linkRequiresSignIn:
      "To open this message, you need to sign in to the server.",
    gitlabSignIn: "Sign in with GitLab",
    browserHint:
      "Sign-in opens in your browser. Ummka doesn’t get your password.",
    otherServer: "Another server",
    savedServers: "Servers on this device",
    savedServersLead: "Servers on the same host can have different paths.",
    selectedServer: "Selected",
    linkWaitingForSignIn: "Message link is waiting for sign-in",
    addServer: "Add server",
    backToSignIn: "Back to sign-in",
    backToServers: "Back to saved servers",
    selectServerError: "Couldn’t switch servers. Try again.",
    methods: "How would you like to sign in?",
    methodsLead: "These are the sign-in methods enabled on this server.",
    restoreSignIn: "Sign in again",
    restoreSignInLead:
      "This server is saved. You’re signed out on this device.",
    cancel: "Cancel",
    browserCancelled: (provider: string) => `Sign-in with ${provider} canceled`,
    password: "Password",
    loginIdentifiers: {
      email: "Email",
      username: "Username",
      ldap: "AD/LDAP username",
    },
    passwordMethod: "Enter your password in this Ummka window",
    passwordCancelled: "Password sign-in canceled",
    passwordUnavailable: "Couldn’t open password sign-in. Try again.",
    guest: "Guest email link",
    methodUnavailable: "Unavailable in Ummka",
    none: "This server has no sign-in methods enabled. Contact your Mattermost administrator.",
    empty: "Enter your server address.",
    protocol: "Use an HTTPS address.",
    "extra-parts":
      "Use the server address without credentials, a query or a fragment.",
    invalid: "Check the server address and port.",
    missing:
      "Mattermost was not found at this address. Check the address and path.",
    network:
      "Couldn’t connect. Check the address and your connection, then try again.",
  },
  ru: {
    title: "Подключите сервер Mattermost",
    lead: "Введите адрес, который открываете в браузере.",
    address: "Адрес сервера",
    hint: "Если Mattermost открыт в подкаталоге, укажите и его.",
    go: "Продолжить",
    busy: "Проверяем…",
    back: "Изменить адрес сервера",
    linkTitle: "Войдите, чтобы открыть сообщение",
    linkLead:
      "Ссылка ведёт на этот сервер. Сообщение откроется сразу после входа.",
    linkCancelledTitle: "Вход отменён",
    linkCancelled: "Сообщение не открыто. Оно откроется, когда вы войдёте.",
    declineLink: "Не открывать ссылку",
    gitlabWindowHint:
      "В отдельном окне можно войти с паролем и кодом из приложения. Ключи доступа (passkey) и аппаратные ключи здесь не поддерживаются.",
    gitlabWindowWaiting: "Продолжите в окне GitLab",
    gitlabWindowUnavailable:
      "Не удалось завершить вход в окне GitLab. Попробуйте ещё раз.",
    browserMethod: "Откроется системный браузер",
    linuxBrowserMethod: "Пока недоступно в Ummka для Linux",
    linuxBrowserOnly:
      "Этот сервер разрешает вход только через браузер. Ummka для Linux пока его не поддерживает.",
    linkRequiresSignIn: "Чтобы открыть сообщение, нужно войти на сервер.",
    gitlabSignIn: "Войти через GitLab",
    browserHint: "Вход откроется в браузере. Пароль Ummka не получает.",
    otherServer: "Другой сервер",
    savedServers: "Серверы на этом устройстве",
    savedServersLead: "Адреса на одном домене различаются подкаталогом.",
    selectedServer: "Выбран",
    linkWaitingForSignIn: "Ссылка на сообщение ждёт входа",
    addServer: "Добавить сервер",
    backToSignIn: "Вернуться ко входу",
    backToServers: "К сохранённым серверам",
    selectServerError: "Не удалось переключить сервер. Попробуйте ещё раз.",
    methods: "Как войти?",
    methodsLead: "Способы входа, которые включены на этом сервере.",
    restoreSignIn: "Войдите снова",
    restoreSignInLead: "Сервер сохранён, вход на этом устройстве завершён.",
    cancel: "Отмена",
    browserCancelled: (provider: string) => `Вход через ${provider} отменён`,
    password: "Пароль",
    loginIdentifiers: {
      email: "Почта",
      username: "Имя пользователя",
      ldap: "Имя пользователя AD/LDAP",
    },
    passwordMethod: "Пароль вводится в этом окне Ummka",
    passwordCancelled: "Вход по паролю отменён",
    passwordUnavailable: "Не удалось открыть форму пароля. Попробуйте ещё раз.",
    guest: "Ссылка на почту гостя",
    methodUnavailable: "Недоступно в Ummka",
    none: "На этом сервере отключены все способы входа. Обратитесь к администратору Mattermost.",
    empty: "Введите адрес сервера.",
    protocol: "Используйте адрес с HTTPS.",
    "extra-parts":
      "Укажите адрес сервера без данных входа, параметров и фрагмента.",
    invalid: "Проверьте адрес сервера и порт.",
    missing:
      "По этому адресу Mattermost не найден. Проверьте адрес и подкаталог.",
    network:
      "Не удалось подключиться. Проверьте адрес и соединение, затем попробуйте ещё раз.",
  },
} as const;

export type EntryLanguage = keyof typeof entryText;
export const accountLanguageLabel = { en: "Language", ru: "Язык" };

export function isEntryLanguage(value: string): value is EntryLanguage {
  return value === "en" || value === "ru";
}

export function accountLanguageName(locale: string) {
  try {
    const [tag] = Intl.getCanonicalLocales(locale.replace(/_/gu, "-"));
    const name = new Intl.DisplayNames([tag], {
      type: "language",
      fallback: "none",
    }).of(tag);
    return name ? name[0].toLocaleUpperCase(tag) + name.slice(1) : locale;
  } catch {
    return locale;
  }
}

export function entryLanguage(languages: readonly string[]): EntryLanguage {
  for (const tag of languages) {
    const primary = tag.split("-", 1)[0].toLowerCase();
    if (isEntryLanguage(primary)) return primary;
  }
  return "en";
}

/** Separator before one item of a localized list ("A, B, and C"). */
export function listSeparator(
  language: EntryLanguage,
  index: number,
  length: number,
  kind: "and" | "or" = "and",
): string {
  if (index === 0) return "";
  if (index < length - 1) return ", ";
  if (language === "ru") return kind === "or" ? " или " : " и ";
  return `${length > 2 ? ", " : " "}${kind} `;
}

export function formatList(
  language: EntryLanguage,
  items: readonly string[],
  kind: "and" | "or" = "and",
): string {
  return items
    .map(
      (item, index) =>
        listSeparator(language, index, items.length, kind) + item,
    )
    .join("");
}
