import type { EntryLanguage } from "../entry/language";
import {
  type DesktopUnread,
  desktopTotals,
} from "../mattermost/desktop-unread";

export type Servers = {
  current: string;
  installations: readonly string[];
};
type Item = { action: string; label: string };

function summary(locale: EntryLanguage, count: number) {
  if (locale === "en") return count === 1 ? "1 mention" : `${count} mentions`;
  const form = new Intl.PluralRules("ru").select(count);
  return `${count} ${form === "one" ? "упоминание" : form === "few" ? "упоминания" : "упоминаний"}`;
}

export function desktopStatus(
  language: EntryLanguage,
  unread: ReadonlyMap<string, DesktopUnread>,
  servers?: Servers,
) {
  const ru = language === "ru";
  const { mentions, unread: unseen } = desktopTotals(unread.values());
  const title = mentions
    ? `Ummka — ${summary(language, mentions)}`
    : unseen
      ? ru
        ? "Ummka — есть новые сообщения"
        : "Ummka — unread messages"
      : "Ummka";
  const menu: (Item | null)[] = [
    { action: "open", label: ru ? "Открыть Ummka" : "Open Ummka" },
    null,
  ];
  if (servers) {
    if (servers.installations.length > 1) {
      for (const server of servers.installations) {
        const value = unread.get(server);
        const count = value?.mentions
          ? ` · ${value.mentions}`
          : value?.unread
            ? " •"
            : "";
        const selected = server === servers.current;
        menu.push({
          action: selected ? "open" : `server:${server}`,
          label: `${selected ? "✓ " : "　"}${server.replace(/^https:\/\//, "")}${count}`,
        });
      }
      menu.push(null);
    }
    menu.push(
      { action: "settings", label: ru ? "Настройки…" : "Settings…" },
      null,
    );
  }
  menu.push({ action: "quit", label: ru ? "Завершить Ummka" : "Quit Ummka" });
  return {
    mark: mentions ? "mention" : unseen ? "unread" : "read",
    title,
    menu,
  };
}
