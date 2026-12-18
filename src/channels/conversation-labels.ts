import type { EntryLanguage } from "../entry/language.ts";
import {
  type Conversation,
  directPartnerId,
} from "../mattermost/channel-profiles.ts";
import { draftCopy } from "./draft-copy.ts";
import { workspaceCopy } from "./workspace-copy.ts";

export function roomHeading(name: string, kind?: string) {
  return kind === "O" || kind === "P" ? `# ${name}` : name;
}

export function conversationLabels(
  room: (Conversation & { deleteAt: number }) | null,
  userId: string,
  language: EntryLanguage,
  nameFor: ((room: Conversation) => string) | null,
) {
  const draft = draftCopy[language];
  const text = workspaceCopy[language].conversation;
  const kind = room?.kind;
  const partner =
    room?.kind === "D" ? directPartnerId(room.name, userId) : null;
  const self = partner === userId;
  let description = "";
  if (room && room.deleteAt > 0) description = text.archived;
  else if (self) description = text.self;
  else if (kind === "O" || kind === "P" || kind === "D" || kind === "G")
    description = text[kind];

  function composer() {
    if (!room) return draft.generic;
    if (kind !== "D" && kind !== "G")
      return draft.channel(room.displayName || room.name);
    if (self) return draft.self;
    const display = nameFor?.(room);
    return display && (kind !== "G" || display !== room.name)
      ? draft.direct(display)
      : draft.generic;
  }

  return {
    description,
    composer,
    partner: room?.deleteAt === 0 ? partner : null,
  };
}
