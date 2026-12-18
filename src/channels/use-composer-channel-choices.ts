import { useEffect, useEffectEvent, useMemo, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { ComposerMentionSource } from "./use-composer-mention-choices.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Channel = Pick<
  TeamSidebar["data"]["channels"][number],
  "id" | "kind" | "displayName" | "name" | "deleteAt"
>;
export type ComposerChannelSource = {
  joined: readonly Channel[];
  search: WorkspaceConnection["searchChannelDirectory"];
  canSearch: boolean;
  delayed: boolean;
  archives: boolean;
};

export const channelChoiceCopy = {
  en: {
    mine: "My channels",
    other: "Other channels",
    public: "Public channel",
    private: "Private channel",
    archived: "Archived channel",
    pending: "Searching for channels…",
    empty: "No channels found.",
    disconnected: "Connect to search for other channels.",
  },
  ru: {
    mine: "Мои каналы",
    other: "Другие каналы",
    public: "Открытый канал",
    private: "Закрытый канал",
    archived: "Архивный канал",
    pending: "Ищем каналы…",
    empty: "Каналы не найдены.",
    disconnected: "Для поиска других каналов нужна связь.",
  },
};

export type ChannelChoice = {
  id: string;
  section: "mine" | "other";
  kind: "public" | "private" | "archived";
  name: string;
  displayName: string;
};

function matches(row: Channel, parts: readonly string[]) {
  const words = [row.name, ...row.displayName.split(/\s+/u)].map((word) =>
    word.toLowerCase(),
  );
  return parts.every((part) => words.some((word) => word.startsWith(part)));
}

export function useComposerChannelChoices(
  source: ComposerMentionSource | undefined,
  term: string | null,
  online: boolean,
  language: EntryLanguage,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const team = source?.teamId;
  const account = source?.account;
  const channel = source?.channel.id;
  const settings = source?.channels;
  const search = settings?.canSearch && online ? settings.search : undefined;
  const [attempt, setAttempt] = useState(0);
  const joined = settings?.joined;
  const searching = Boolean(search) && term !== null;
  const memberIds = useMemo(
    () =>
      searching
        ? joined
            ?.filter((row) => row.kind === "O" || row.kind === "P")
            .map((row) => row.id)
            .sort()
            .join(",")
        : undefined,
    [searching, joined],
  );
  const request = useMemo(
    () =>
      search && team && term !== null
        ? { search, team, term, account, channel, attempt, memberIds }
        : null,
    [search, team, term, account, channel, attempt, memberIds],
  );
  const [result, setResult] = useState<{
    request: NonNullable<typeof request>;
    rows: Channel[];
    failed: boolean;
  } | null>(null);
  const issue = useEffectEvent((error: unknown) => {
    const status = workspaceFailure(error, "network");
    if (status === "session" || status === "unauthorized") sessionIssue(status);
    return status === "network" || status === "storage";
  });
  useEffect(() => {
    if (!request) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const { search, team, term } = request;
    const timer = window.setTimeout(async () => {
      try {
        const rows = await search(team, term, signal);
        if (!signal.aborted) setResult({ request, rows, failed: false });
      } catch (error) {
        if (!signal.aborted)
          setResult({ request, rows: [], failed: issue(error) });
      }
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [request]);

  const settled = result?.request === request ? result : null;
  const results = settled?.rows;
  const archives = settings?.archives;
  const choices = useMemo(() => {
    const choices: ChannelChoice[] = [];
    if (term === null || !joined) return choices;
    const parts = term.split(/\s+/u);
    const members = new Map(joined.map((row) => [row.id, row]));
    const rows = new Map<string, Channel>();
    for (const row of joined) if (matches(row, parts)) rows.set(row.id, row);
    for (const row of results ?? []) {
      // The directory confirms the search match. The live sidebar owns the
      // current identity and archive state of channels we have joined.
      rows.set(row.id, members.get(row.id) ?? row);
    }
    for (const row of rows.values()) {
      const mine = members.has(row.id);
      if (
        (row.kind !== "P" && row.kind !== "O") ||
        (row.deleteAt && (!archives || !mine))
      )
        continue;
      choices.push({
        id: row.id,
        name: row.name,
        displayName: row.displayName,
        section: mine ? "mine" : "other",
        kind: row.deleteAt
          ? "archived"
          : row.kind === "P"
            ? "private"
            : "public",
      });
    }
    choices.sort(
      (a, b) =>
        Number(a.section === "other") - Number(b.section === "other") ||
        Number(a.kind === "archived") - Number(b.kind === "archived") ||
        Number(b.name === term) - Number(a.name === term) ||
        a.displayName.localeCompare(b.displayName, language) ||
        a.name.localeCompare(b.name, language),
    );
    return choices;
  }, [term, joined, results, archives, language]);
  return {
    choices,
    pending: Boolean(request && !settled),
    failed: settled?.failed === true,
    retry,
  };
  function retry() {
    setAttempt((n) => n + 1);
  }
}
