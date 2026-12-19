import { useState } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  BulkReadConfirmation,
  bulkReadCopy,
  bulkReadStatus,
} from "./BulkReadConfirmation.tsx";
import { SidebarActionIcon } from "./SidebarActionMenu.tsx";
import { useTeamThreadRead } from "./use-team-thread-read.ts";
import type { useWorkspaceThreadInbox } from "./use-workspace-thread-inbox.ts";

export function useThreadReadAction(
  workspace: TeamWorkspace,
  inbox: ReturnType<typeof useWorkspaceThreadInbox>,
  teamName: string,
  language: EntryLanguage,
) {
  const { connection, team, online, sessionIssue } = workspace;
  const bulk = useTeamThreadRead(connection, team.id, sessionIssue);
  const text = bulkReadCopy[language];
  const [prompt, setPrompt] = useState<{
    scope: typeof bulk.scope;
    opener: HTMLButtonElement;
    title: string;
    description: string;
    send: () => void;
  } | null>(null);
  const confirming = online && prompt?.scope === bulk.scope;
  if (prompt && !confirming) setPrompt(null);

  const checkOnly = bulk.phase === "unknown";
  const label = checkOnly ? text.check : text.team;
  const disabled =
    !online ||
    bulk.phase === "writing" ||
    bulk.phase === "checking" ||
    (!checkOnly && !inbox.state?.totals.value?.totalUnreadThreads);

  function activate(opener: HTMLButtonElement) {
    const model = inbox.model;
    if (disabled || !model) return;
    const run = () => {
      void bulk.run(
        (signal) => connection.markTeamThreadsRead(team.id, signal),
        model.checkReadState,
      );
    };
    if (checkOnly) run();
    else
      setPrompt({
        scope: bulk.scope,
        opener,
        title: text.teamQuestion,
        description: text.teamScope(teamName),
        send: run,
      });
  }

  return {
    status: bulkReadStatus(bulk.phase, language),
    button: inbox.visible ? (
      <button
        type="button"
        className="channels-icon-action pane-header-action"
        aria-label={label}
        data-tooltip={label}
        aria-haspopup={checkOnly ? undefined : "dialog"}
        aria-disabled={disabled || undefined}
        onClick={(event) => activate(event.currentTarget)}
      >
        <SidebarActionIcon name="checks" />
      </button>
    ) : null,
    confirmation: confirming && (
      <BulkReadConfirmation
        language={language}
        opener={prompt.opener}
        title={prompt.title}
        description={prompt.description}
        cancel={() => setPrompt(null)}
        confirm={() => {
          setPrompt(null);
          prompt.send();
        }}
      />
    ),
  };
}
