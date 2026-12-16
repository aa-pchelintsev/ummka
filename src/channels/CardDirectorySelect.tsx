import {
  type ComponentProps,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { WindowSelect } from "../controls/WindowSelect.tsx";
import type {
  CardDirectoryItem,
  CardDirectoryPage,
} from "../mattermost/card-directory.ts";
import type { NameFormat } from "../mattermost/channel-profiles.ts";
import type { DirectorySelection } from "./card-commands.ts";
import { DirectoryChannelIcon } from "./DirectoryChannelIcon.tsx";
import { initials } from "./profile-initials.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

export type DirectoryContext = {
  account: Pick<WorkspaceConnection, "readCardDirectory" | "lifetime">;
  teamId: string;
  format: NameFormat;
  sessionIssue: (issue: "unauthorized" | "session") => void;
};
type Result = CardDirectoryPage & { phase: "loading" | "ready" | "failed" };
const empty: Result = { phase: "loading", items: [], nextPage: null };
const text = {
  en: {
    back: "Back",
    retry: "Retry",
    failed: "Could not load the list.",
    offline: "Offline.",
    private: "Private",
    archive: "Archived",
    users: ["Name or @username", "Searching for people…", "No people found."],
    channels: [
      "Name or ~handle",
      "Searching for channels…",
      "No channels found.",
    ],
  },
  ru: {
    back: "Назад",
    retry: "Повторить",
    failed: "Не удалось загрузить список.",
    offline: "Нет подключения к серверу.",
    private: "Приватный канал",
    archive: "Архив",
    users: ["Имя или @логин", "Ищем людей…", "Никого не нашли."],
    channels: ["Название или ~адрес", "Ищем каналы…", "Каналы не найдены."],
  },
};
function handle(item: CardDirectoryItem) {
  return item.kind === "user" ? "@" + item.username : "~" + item.name;
}

export function CardDirectorySelect({
  context,
  source,
  command,
  locale,
  online,
  selected,
  onChange,
  ...props
}: {
  context: DirectoryContext;
  source: DirectorySelection["kind"];
  command: NonNullable<ComponentProps<typeof WindowSelect>["command"]>;
  label: string;
  disabled: boolean;
  online: boolean;
  locale: keyof typeof text;
  selected?: DirectorySelection;
  onChange: (selection: DirectorySelection) => void;
}) {
  const { account, teamId, format, sessionIssue } = context;
  const [lookup, setLookup] = useState<{
    account: DirectoryContext["account"];
    term: string;
  } | null>(null);
  const term = lookup?.account === account ? lookup.term : null;
  const [result, setResult] = useState<Result>(empty);
  const more = useRef<(() => void) | null>(null);
  const { onOpenChange } = command;
  const opened = useCallback(
    (active: boolean) => {
      setLookup(active ? { account, term: "" } : null);
      onOpenChange?.(active);
    },
    [account, onOpenChange],
  );
  useLayoutEffect(() => {
    setResult(empty);
    if (term === null || !online || account.lifetime.aborted) return;
    const controller = new AbortController();
    const { signal } = controller;
    let current: CardDirectoryPage = { items: [], nextPage: null };
    let reading = false;
    async function load() {
      if (
        reading ||
        signal.aborted ||
        account.lifetime.aborted ||
        term === null
      )
        return;
      reading = true;
      setResult({ ...current, phase: "loading" });
      try {
        const ids = new Set(current.items.map((item) => item.id));
        let skipped = 0;
        for (;;) {
          const page = await account.readCardDirectory(
            source === "users"
              ? { source, teamId, format, term, page: current.nextPage ?? 0 }
              : { source, teamId, term },
            signal,
          );
          if (signal.aborted || account.lifetime.aborted) return;
          const added = page.items.filter((item) => !ids.has(item.id));
          current = {
            items: [...current.items, ...added],
            nextPage: page.nextPage,
          };
          if (added.length || page.nextPage === null) break;
          // A full overlap cannot trigger another scroll. Skip at most one
          // replay of the loaded set if a server ignores the page offset.
          skipped += page.items.length;
          if (!page.items.length || skipped > ids.size)
            throw new Error("Repeated directory pages");
        }
        setResult({ ...current, phase: "ready" });
      } catch (error) {
        if (signal.aborted || account.lifetime.aborted) return;
        const issue = workspaceFailure(error, "network");
        if (issue === "unauthorized" || issue === "session")
          sessionIssue(issue);
        // The failure may be an access change. Retry from the first page.
        current = empty;
        setResult({ ...empty, phase: "failed" });
      } finally {
        reading = false;
      }
    }
    more.current = () => void load();
    const timer = term ? setTimeout(() => void load(), 240) : undefined;
    if (!term) void load();
    return () => {
      clearTimeout(timer);
      more.current = null;
      controller.abort();
    };
  }, [account, teamId, format, source, term, online, sessionIssue]);
  const copy = text[locale];
  const [placeholder, loading, none] = copy[source];
  const failed = result.phase === "failed";
  const status = !online
    ? copy.offline
    : failed
      ? copy.failed
      : result.phase === "loading" && !result.items.length
        ? loading
        : undefined;
  const retry = () => more.current?.();
  return (
    <WindowSelect
      {...props}
      disabled={
        props.disabled ||
        (lookup !== null && term === null) ||
        account.lifetime.aborted
      }
      command={{ ...command, onOpenChange: opened }}
      value={selected?.id ?? null}
      commitUnchanged
      search={{
        back: copy.back,
        currentLabel: selected?.handle ?? "",
        placeholder,
        empty: none,
        remote: {
          query: (term) => setLookup({ account, term }),
          status,
          more:
            result.nextPage !== null && result.phase === "ready"
              ? retry
              : undefined,
          retry:
            failed && online ? { label: copy.retry, run: retry } : undefined,
        },
      }}
      options={result.items.map((item) => ({
        value: item.id,
        label: item.label,
        mark:
          item.kind === "user" ? (
            initials(item.label)
          ) : (
            <DirectoryChannelIcon
              kind={
                item.archived ? "archived" : item.private ? "private" : "public"
              }
              size={14}
            />
          ),
        detail:
          item.kind === "user"
            ? handle(item)
            : [
                handle(item),
                item.private && copy.private,
                item.archived && copy.archive,
              ]
                .filter(Boolean)
                .join(" · "),
      }))}
      onChange={(id) => {
        const item = result.items.find((option) => option.id === id);
        if (!online || !item || account.lifetime.aborted || term === null)
          return;
        onChange({ kind: source, id, handle: handle(item) });
      }}
    />
  );
}
