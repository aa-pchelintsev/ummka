import { useContext, useEffect, useId, useMemo, useState } from "react";
import russianCities from "../../vendor/timezones/ru.json";
import { usesCommandKey } from "../build-platform";
import { WindowSelect } from "../controls/WindowSelect";
import { AccountDisplayLanguage } from "../entry/account-display-language.ts";
import {
  accountLanguageLabel,
  accountLanguageName,
  type EntryLanguage,
  isEntryLanguage,
} from "../entry/language";
import type { AccountDisplayTimezone } from "../entry/use-account-display-timezone.ts";
import { directoryProblem } from "../mattermost/account-directory-error.ts";
import {
  type AccountDisplaySetting,
  matchesAccountDisplaySetting,
  previewAccountDisplaySetting,
} from "../mattermost/account-display-setting";
import {
  type AccountTimezone,
  automaticTimezone,
} from "../mattermost/account-display-timezone.ts";
import { validTimezone } from "../mattermost/profile-timezone.ts";
import { searchTimezoneOffsetSeconds } from "../mattermost/search-timezone.ts";
import type { WorkspacePreferences } from "../mattermost/workspace-preferences";
import type { SidebarCommandContext } from "./SidebarCommands";
import { verifyPreference, writeMismatch } from "./use-sidebar-actions";

export type AccountPreferenceContext = Pick<
  SidebarCommandContext,
  "connection" | "online" | "actions"
> & { sessionIssue: (issue: "session" | "unauthorized") => void };

function namedOffset(zone: string, at: Date) {
  const offset = Math.trunc(searchTimezoneOffsetSeconds(zone, at) / 60);
  const hours = Math.floor(Math.abs(offset) / 60);
  const minutes = Math.abs(offset) % 60;
  return offset
    ? `UTC${offset < 0 ? "-" : "+"}${hours}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`
    : "UTC";
}

const cityLabels = new Map(Object.entries(russianCities));

function zoneLabel(zone: string, language: EntryLanguage) {
  const name = language === "ru" && cityLabels.get(zone);
  if (name) return name;
  return zone.slice(zone.lastIndexOf("/") + 1).replace(/_/g, " ");
}

export const accountPreferenceNames = {
  ru: {
    clock: "Время",
    accountTimezone: "Часовой пояс",
    nameFormat: "Имена людей",
    postPresence: "Статус на аватарах",
    send: "Отправка",
    collapsePreviews: "Изображения",
    linkPreviews: "Предпросмотр ссылок",
    quickReactions: "Недавние реакции при наведении",
    clickToReply: "Открывать тред щелчком по сообщению",
    renderEmoticons: "Заменять :) на эмодзи",
    accountLocale: accountLanguageLabel.ru,
  },
  en: {
    clock: "Time",
    accountTimezone: "Time zone",
    nameFormat: "Teammate names",
    postPresence: "Show online availability on profile images",
    send: "Send messages",
    collapsePreviews: "Images",
    linkPreviews: "Link previews",
    quickReactions: "Recent reactions on hover",
    clickToReply: "Open threads by clicking a message",
    renderEmoticons: "Render emoticons as emojis",
    accountLocale: accountLanguageLabel.en,
  },
};

export function AccountPreferenceSettings({
  page,
  preferences,
  displayTimezone,
  cachedTimezone,
  context,
  language,
  lockNames,
  desktop,
  linkPreviewsEnabled,
  emojiPickerEnabled,
  saved,
  failed,
}: {
  page: "display" | "messages";
  preferences: WorkspacePreferences | null;
  displayTimezone?: AccountDisplayTimezone;
  cachedTimezone?: AccountTimezone;
  context: AccountPreferenceContext;
  language: EntryLanguage;
  lockNames: boolean;
  desktop: boolean;
  linkPreviewsEnabled: boolean;
  emojiPickerEnabled: boolean;
  saved: (key: string, title: string) => void;
  failed: (key: string, title: string) => void;
}) {
  const ru = language === "ru";
  const accountLanguage = useContext(AccountDisplayLanguage);
  const offlineId = useId();
  const label = (r: string, e: string) => (ru ? r : e);
  const names = accountPreferenceNames[language];
  const mod = usesCommandKey ? "⌘" : "Ctrl";
  const display = preferences?.display,
    composer = preferences?.composerKeys;
  const missingPreferences = (
    <p role="status">
      {page === "display"
        ? label(
            "Часть настроек аккаунта ещё не загружена.",
            "Some account settings haven’t loaded yet.",
          )
        : label(
            "Настройки аккаунта ещё не загружены.",
            "Account settings haven’t loaded yet.",
          )}
    </p>
  );
  const reason = context.online
    ? undefined
    : label(
        "Для изменения подключитесь к серверу.",
        "Connect to the server to change this setting.",
      );
  // One notice explains the offline state; each control refers to it.
  const offline = reason && (
    <p className="settings-offline" id={offlineId}>
      {reason}
    </p>
  );
  const disabled = (kind: AccountDisplaySetting["kind"]) =>
    !context.online || !!context.actions.blocked([kind]);
  function save(setting: AccountDisplaySetting, title: string) {
    if (!context.online || (setting.kind === "nameFormat" && lockNames)) return;
    const { connection, actions } = context;
    actions.run({
      target: "preferences",
      keys: [setting.kind],
      onVerified: () => saved(setting.kind, title),
      onWriteFailure: () => failed(setting.kind, title),
      previewPreferences: (current) =>
        previewAccountDisplaySetting(current, setting),
      write: (signal) =>
        connection.updateAccountDisplaySetting(setting, signal),
      verify: verifyPreference(connection, (current) =>
        matchesAccountDisplaySetting(current, setting),
      ),
    });
  }
  function toggle(
    kind:
      | "quickReactions"
      | "linkPreviews"
      | "postPresence"
      | "clickToReply"
      | "renderEmoticons",
    title: string,
    checked: boolean,
    help?: string,
  ) {
    const unavailable = disabled(kind);
    const helpId = help ? `${offlineId}-${kind}` : undefined;
    return (
      <label
        className="settings-check"
        data-disabled={unavailable || undefined}
      >
        <input
          type="checkbox"
          checked={checked}
          aria-disabled={unavailable || undefined}
          aria-label={title}
          aria-describedby={
            [helpId, reason && offlineId].filter(Boolean).join(" ") || undefined
          }
          onChange={(event) => {
            if (!unavailable)
              save({ kind, value: event.target.checked }, title);
          }}
        />
        <span>
          <span>{title}</span>
          {help && <small id={helpId}>{help}</small>}
        </span>
      </label>
    );
  }
  function select(
    kind: "clock" | "nameFormat" | "send" | "collapsePreviews",
    title: string,
    value: string,
    options: readonly (readonly [string, string])[],
    mutation: (value: string) => AccountDisplaySetting | undefined,
    locked?: string,
  ) {
    return (
      <WindowSelect
        label={title}
        value={value}
        options={options.map(([value, label]) => ({ value, label }))}
        onChange={(value) => {
          const setting = mutation(value);
          if (setting) save(setting, title);
        }}
        disabled={disabled(kind) || !!locked}
        disabledReason={locked}
        describedBy={reason && offlineId}
      />
    );
  }
  if (page === "messages") {
    if (!composer) return missingPreferences;
    const current = composer.sendOnCtrlEnter
      ? "mod"
      : composer.codeBlockOnCtrlEnter
        ? "code"
        : "enter";
    return (
      <div className="settings-fields" data-page="messages">
        {offline}
        <h4>{label("Редактор", "Composer")}</h4>
        {select(
          "send",
          names.send,
          current,
          [
            [
              "enter",
              label(
                "Enter, новая строка — Shift+Enter",
                "Enter, new line with Shift+Enter",
              ),
            ],
            [
              "mod",
              label(
                `${mod}+Enter, Enter — новая строка`,
                `${mod}+Enter, new line with Enter`,
              ),
            ],
            [
              "code",
              label(
                `${mod}+Enter только в блоке кода`,
                `${mod}+Enter in code blocks only`,
              ),
            ],
          ],
          (value) => {
            if (value === "enter" || value === "mod" || value === "code")
              return { kind: "send", value };
          },
        )}
      </div>
    );
  }
  return (
    <div className="settings-fields">
      {offline}
      {preferences && display ? (
        <>
          <h4>{label("Сообщения", "Messages")}</h4>
          {desktop &&
            toggle(
              "clickToReply",
              names.clickToReply,
              display.clickToReply !== false,
            )}
          {desktop &&
            emojiPickerEnabled &&
            toggle(
              "quickReactions",
              names.quickReactions,
              display.oneClickReactionsEnabled,
            )}
          {toggle(
            "renderEmoticons",
            names.renderEmoticons,
            display.renderEmoticons !== false,
          )}
          {linkPreviewsEnabled &&
            toggle(
              "linkPreviews",
              names.linkPreviews,
              display.linkPreviews !== false,
            )}
          {desktop &&
            select(
              "collapsePreviews",
              names.collapsePreviews,
              display.collapsePreviews ? "collapsed" : "expanded",
              [
                ["expanded", label("Развёрнуты", "Expanded")],
                ["collapsed", label("Свёрнуты", "Collapsed")],
              ],
              (value) => ({
                kind: "collapsePreviews",
                value: value === "collapsed",
              }),
            )}
          <h4>{label("Люди и время", "People and time")}</h4>
          {select(
            "nameFormat",
            names.nameFormat,
            preferences.nameFormat,
            [
              ["full_name", label("Имя и фамилия", "Full name")],
              [
                "nickname_full_name",
                label("Псевдоним, иначе имя", "Nickname or full name"),
              ],
              ["username", label("Логин", "Username")],
            ],
            (value) => {
              if (
                value === "username" ||
                value === "full_name" ||
                value === "nickname_full_name"
              )
                return { kind: "nameFormat", value };
            },
            lockNames
              ? label(
                  "Задаёт администратор сервера",
                  "Set by your server administrator",
                )
              : undefined,
          )}
          {toggle(
            "postPresence",
            names.postPresence,
            display.showPostPresence !== false,
            label(
              "В сети, отошёл, не беспокоить",
              "Online, away, do not disturb",
            ),
          )}
          {select(
            "clock",
            names.clock,
            display.useMilitaryTime ? "24" : "12",
            [
              ["24", label("24 часа · 16:05", "24-hour · 16:05")],
              ["12", label("12 часов · 4:05 PM", "12-hour · 4:05 PM")],
            ],
            (value) => ({ kind: "clock", value: value === "24" }),
          )}
        </>
      ) : (
        <>
          {missingPreferences}
          <h4>{label("Люди и время", "People and time")}</h4>
        </>
      )}
      {displayTimezone && (
        <AccountTimezoneSelect
          preference={displayTimezone}
          cached={cachedTimezone}
          context={context}
          language={language}
          offlineId={reason && offlineId}
          saved={saved}
          failed={failed}
        />
      )}
      {accountLanguage && (
        <AccountLanguageSelect
          preference={accountLanguage}
          language={language}
          offlineId={reason && offlineId}
        />
      )}
    </div>
  );
}

function AccountTimezoneSelect({
  preference,
  cached,
  context,
  language,
  offlineId,
  saved,
  failed,
}: {
  preference: AccountDisplayTimezone;
  cached?: AccountTimezone;
  context: AccountPreferenceContext;
  language: EntryLanguage;
  offlineId?: string;
  saved: (key: string, title: string) => void;
  failed: (key: string, title: string) => void;
}) {
  const key = "accountTimezone";
  const title = accountPreferenceNames[language][key];
  const ru = language === "ru";
  const { actions, connection, online, sessionIssue } = context;
  const { value, refresh, deviceZone, readFailed } = preference;
  const shown = value ?? cached;
  const selection = shown?.selection ?? "";
  const automatic = `${ru ? "Автоматически" : "Automatic"} · ${zoneLabel(deviceZone, language)}`;
  const currentLabel =
    selection === automaticTimezone
      ? automatic
      : selection
        ? zoneLabel(selection, language)
        : shown
          ? ru
            ? "Выберите пояс"
            : "Select a time zone"
          : "—";

  const [attempt, retry] = useState(0);
  const [catalog, setCatalog] = useState<{
    owner: AccountPreferenceContext["connection"];
    attempt: number;
    zones: string[] | null;
  }>();
  useEffect(() => {
    if (!online) {
      setCatalog(undefined);
      return;
    }
    const controller = new AbortController();
    const finish = (zones: string[] | null) => {
      if (!controller.signal.aborted)
        setCatalog({ owner: connection, zones, attempt });
    };
    connection
      .readSupportedTimezones(controller.signal)
      .then(finish, (error) => {
        const issue = directoryProblem(error);
        if (controller.signal.aborted) return;
        if (typeof issue === "string") sessionIssue(issue);
        else finish(null);
      });
    return () => controller.abort();
  }, [connection, online, attempt, sessionIssue]);
  const zones =
    catalog?.owner === connection && catalog.attempt === attempt
      ? catalog.zones
      : undefined;
  const cities = useMemo(() => {
    if (!zones) return [];
    const manual = [];
    for (const zone of new Set(zones)) {
      if (!validTimezone(zone)) continue;
      manual.push({
        value: zone,
        label: zoneLabel(zone, language),
        detail: zone,
      });
    }
    const collator = new Intl.Collator(language);
    manual.sort((a, b) => collator.compare(a.label, b.label));
    return [
      {
        value: automaticTimezone,
        label: automatic,
        detail: deviceZone,
      },
      ...manual,
    ];
  }, [zones, automatic, deviceZone, language]);
  const [openedAt, setOpenedAt] = useState<Date>();
  const options = useMemo(
    () =>
      openedAt
        ? cities.map((city) => ({
            ...city,
            suffix: namedOffset(city.detail, openedAt),
          }))
        : cities,
    [cities, openedAt],
  );
  const listStatusId = useId();
  const listFailed = online && zones === null;
  const listLoading = online && zones === undefined && !!value;
  const showListStatus = listFailed || listLoading;
  return (
    <>
      <WindowSelect
        label={title}
        value={selection}
        options={options}
        search={{
          currentLabel,
          onOpen: () => setOpenedAt(new Date()),
          placeholder: ru
            ? "Город, часовой пояс или UTC"
            : "City, time zone or UTC",
          empty: ru ? "Ничего не найдено" : "No results",
          back: ru ? "Назад" : "Back",
        }}
        disabled={!value || !online || !zones || !!actions.blocked([key])}
        disabledReason={
          !value && online && !readFailed
            ? ru
              ? "Пояс аккаунта ещё не загружен"
              : "The account time zone hasn’t loaded"
            : undefined
        }
        describedBy={showListStatus ? listStatusId : offlineId}
        onChange={(selection) => {
          if (!value || !online || !selection) return;
          actions.run({
            target: "preferences",
            keys: [key],
            verifyBeforeFeedback: true,
            write: (signal) =>
              connection.updateAccountDisplayTimezone(selection, signal),
            verify: async (signal) =>
              (await refresh(signal)).selection === selection || writeMismatch,
            onVerified: () => saved(key, title),
            onWriteFailure: () => failed(key, title),
          });
        }}
      />
      <div
        className={
          showListStatus ? "settings-result" : "workspace-announcement"
        }
      >
        <span id={listStatusId} role="status" aria-live="polite">
          {listLoading &&
            (ru ? "Загружаем список часовых поясов…" : "Loading time zones…")}
          {listFailed &&
            (ru
              ? "Не удалось загрузить список часовых поясов."
              : "Couldn’t load the list of time zones.")}
        </span>
        {listFailed && (
          <button
            type="button"
            className="form-action"
            onClick={(event) => {
              event.currentTarget
                .closest("section")
                ?.focus({ preventScroll: true });
              retry((previous) => previous + 1);
            }}
          >
            {ru ? "Повторить" : "Retry"}
          </button>
        )}
      </div>
    </>
  );
}

function AccountLanguageSelect({
  preference,
  language,
  offlineId,
}: {
  preference: NonNullable<React.ContextType<typeof AccountDisplayLanguage>>;
  language: EntryLanguage;
  offlineId?: string;
}) {
  const { locale, availableLanguages, canChange, change, changing } =
    preference;
  const title = accountPreferenceNames[language].accountLocale;
  const ru = language === "ru";
  const options = [
    { value: "ru" as const, label: "Русский" },
    { value: "en" as const, label: "English" },
  ].filter(
    ({ value }) => !availableLanguages || availableLanguages.includes(value),
  );
  const current = locale || language;
  const unavailable = !options.some(({ value }) => value === current);
  const unsupported = Boolean(locale) && !isEntryLanguage(current);
  const serverRestricted = Boolean(locale) && unavailable && !unsupported;
  const unavailableLabel = unsupported
    ? " (not supported)"
    : serverRestricted
      ? " (unavailable on this server)"
      : "";
  const hint = [];
  if (unsupported)
    hint.push(
      "Ummka is using English for the interface and dates because this account language isn’t supported.",
    );
  if (serverRestricted)
    hint.push(
      "Ummka is using English for the interface and dates because this account language isn’t available on this server.",
    );
  if (options.length === 0)
    hint.push(
      ru
        ? "На этом сервере нет языков, которые поддерживает Умка."
        : "No languages supported by Ummka are available on this server.",
    );
  return (
    <WindowSelect
      label={title}
      value={current}
      options={[
        ...(unavailable
          ? [
              {
                value: current,
                label: accountLanguageName(current) + unavailableLabel,
                disabledReason: !locale
                  ? ru
                    ? "Текущий язык интерфейса"
                    : "Current interface language"
                  : "Current Mattermost account language",
              },
            ]
          : []),
        ...options,
      ]}
      hint={hint.join(" ") || (ru ? "Интерфейс и даты" : "Interface and dates")}
      disabled={!canChange || changing || options.length === 0}
      describedBy={offlineId}
      commitUnchanged={!locale}
      onChange={(value) => {
        if (isEntryLanguage(value)) void change(value);
      }}
    />
  );
}
