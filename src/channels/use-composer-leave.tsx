import { useContext, useLayoutEffect, useRef, useState } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { WorkingPersonalChannel } from "../mattermost/account-draft-files.ts";
import { WriteSuperseded } from "../mattermost/mutation-error.ts";
import type { DraftLocation } from "../mattermost/native-rest.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  channelLeaveAction,
  channelLeaveRestriction,
} from "./channel-leave-action.ts";
import { draftCopy } from "./draft-copy.ts";
import { LeaveChannelPrompt } from "./LeaveChannelPrompt.tsx";
import { PrivateMessages } from "./PrivateSystemMessages.tsx";
import type { useCloseConversations } from "./use-close-conversations.ts";
import type { SidebarActions } from "./use-sidebar-actions.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Channel = TeamSidebar["data"]["channels"][number] & {
  catalogTeamId?: string;
};
type Request = {
  revision: string;
  isCurrent: () => boolean;
  opener: HTMLElement | null;
  announce?: (text: string) => void;
  group?: symbol;
};
export type LeaveCommand = (
  place: DraftLocation,
  draft: Request,
  signal: AbortSignal,
) => Promise<void>;
type Prompt = { signal: AbortSignal; finish: (confirmed: boolean) => void };

export function useComposerLeave(
  workspace: TeamWorkspace,
  language: EntryLanguage,
  channels: readonly Channel[] | undefined,
  personalChannel: WorkingPersonalChannel | undefined,
  guest: boolean,
  online: boolean,
  actions: SidebarActions,
  closing: ReturnType<typeof useCloseConversations>,
  report: (message: string) => void,
) {
  const personal = useContext(PrivateMessages);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const disconnects = useRef(0);
  useLayoutEffect(() => {
    if (!online) disconnects.current++;
  }, [online]);
  const current = useRef({
    channels,
    personalChannel,
    guest,
    online,
    actions,
    closing,
  });
  useLayoutEffect(() => {
    current.current = {
      channels,
      personalChannel,
      guest,
      online,
      actions,
      closing,
    };
  });
  useLayoutEffect(() => {
    if (prompt && !online) prompt.finish(false);
  }, [prompt, online]);
  const ru = language === "ru";
  const { connection, team } = workspace;
  const submit: LeaveCommand = async (place, draft, signal) => {
    const started = disconnects.current;
    const getChannel = () =>
      current.current.channels?.find((room) => room.id === place.channelId) ??
      (current.current.personalChannel?.id === place.channelId
        ? current.current.personalChannel
        : undefined);
    const channel = getChannel();
    if (!current.current.online || signal.aborted || !draft.isCurrent()) return;
    const note = (text: string) => {
      if (personal) {
        personal.add(place, text, true, draft.group);
        if (!signal.aborted && draft.opener?.isConnected)
          draft.announce?.(text);
      } else report(text);
    };
    const clear = async () => {
      await connection.saveDraft({
        ...place,
        expectedRevision: draft.revision,
        message: "",
      });
    };
    const refuse = async (reason: string) => {
      note(reason);
      try {
        await clear();
      } catch (error) {
        const issue = workspaceFailure(error, "storage");
        if (issue === "session" || issue === "unauthorized")
          workspace.sessionIssue(issue);
        else
          note(
            ru ? "Не удалось очистить черновик." : "Couldn’t clear the draft.",
          );
      }
    };
    if (place.rootId) {
      await refuse(
        ru
          ? "`/leave` в треде не работает. Покиньте канал из его ленты."
          : "`/leave` doesn’t work in a thread. Leave from the channel instead.",
      );
      return;
    }
    if (!channel || channel.deleteAt) return;
    const chat = channel.kind === "D" || channel.kind === "G";
    const refusal = (room: Channel) => {
      if (chat) return;
      const restriction = channelLeaveRestriction(room);
      if (restriction === "default")
        return ru
          ? "Из общего канала нельзя выйти: в нём состоят все участники команды."
          : "You can’t leave Town Square. All team members belong to this channel.";
      if (
        // The slash command also refuses guests locally. Menus allow confirmation.
        restriction === "group" ||
        current.current.guest ||
        room.roles?.split(" ").includes("channel_guest")
      )
        return ru
          ? "У вас нет права покинуть этот канал."
          : "You don’t have permission to leave this channel.";
    };
    const reason = refusal(channel);
    if (reason) {
      await refuse(reason);
      return;
    }
    if (channel.kind === "P") {
      const confirmed = await new Promise<boolean>((resolve) => {
        const cancel = () => finish(false);
        const finish = (answer: boolean) => {
          signal.removeEventListener("abort", cancel);
          setPrompt((value) => (value?.finish === finish ? null : value));
          resolve(answer);
        };
        signal.addEventListener("abort", cancel, { once: true });
        setPrompt({ signal, finish });
      });
      if (!confirmed) {
        if (!signal.aborted) draft.opener?.focus({ preventScroll: true });
        return;
      }
    }
    const stillCurrent = () => {
      const room = getChannel();
      return (
        !signal.aborted &&
        (!draft.opener || draft.opener.isConnected) &&
        current.current.online &&
        started === disconnects.current &&
        draft.isCurrent() &&
        room?.kind === channel.kind &&
        !room.deleteAt &&
        !refusal(room)
      );
    };
    const beforeWrite = async () => {
      if (!stillCurrent()) throw new WriteSuperseded();
      const saved = await connection
        .readDraft(place)
        .catch((error: unknown) => {
          if (stillCurrent()) {
            const issue = workspaceFailure(error, "storage");
            if (issue === "session" || issue === "unauthorized")
              workspace.sessionIssue(issue);
            else note(draftCopy[language].draftReadFailed);
          }
          throw new WriteSuperseded();
        });
      if (saved.revision !== draft.revision || !stillCurrent())
        throw new WriteSuperseded();
    };
    // Check the revision before handing off to an operation that can outlive the editor.
    // The operation checks again after native preparation, immediately before its write.
    try {
      await beforeWrite();
    } catch (error) {
      if (error instanceof WriteSuperseded) return;
      throw error;
    }
    const settled = (accepted: boolean, reason?: string | null) => {
      if (!accepted) {
        note(
          reason ||
            (ru
              ? "Вы по-прежнему в этой беседе."
              : "You are still in this conversation."),
        );
        return;
      }
      void clear().catch(() =>
        report(
          ru ? "Не удалось очистить черновик." : "Couldn’t clear the draft.",
        ),
      );
    };
    if (chat) {
      current.current.closing
        .action(channel.id, channel.kind, false)
        ?.activate({
          catalogTeamId: channel.catalogTeamId ?? team.id,
          current: stillCurrent,
          beforeWrite,
          settled,
        });
      return;
    }
    const { actions } = current.current;
    const pending = actions.blocked(["leave:" + channel.id]);
    if (pending) {
      if (pending.phase === "retry") actions.retry(pending);
      return;
    }
    actions.run(
      channelLeaveAction(
        connection,
        team.id,
        channel.id,
        workspace.sessionIssue,
        (reason) => settled(false, reason),
        beforeWrite,
      ),
    );
  };
  return {
    submit,
    dialog: prompt && !prompt.signal.aborted && (
      <LeaveChannelPrompt
        language={language}
        privateChannel
        offline={!online}
        cancel={() => prompt.finish(false)}
        confirm={() => prompt.finish(true)}
      />
    ),
  };
}
