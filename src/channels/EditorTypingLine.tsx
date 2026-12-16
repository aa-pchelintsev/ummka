import { Fragment, useMemo, useSyncExternalStore } from "react";
import { isMobile } from "../build-platform.ts";
import { type EntryLanguage, listSeparator } from "../entry/language.ts";
import type { TimelineAuthor } from "./TimelinePost.tsx";
import { useFittingNames } from "./use-fitting-names.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Participant = { id: string; name: string; bot: boolean };

function TypingGroup({
  people,
  active = true,
  language,
  limit,
}: {
  people: Participant[];
  active?: boolean;
  language: EntryLanguage;
  limit: number;
}) {
  if (!people.length) return null;
  const ru = language === "ru";
  const single = people.length === 1;
  const bot = people[0].bot;
  const verb = ru
    ? bot
      ? ["работает", "работают"]
      : ["печатает", "печатают"]
    : bot
      ? ["is working", "are working"]
      : ["is typing", "are typing"];
  if (limit === 0) {
    const label = ru
      ? bot
        ? "Работают"
        : "Печатают"
      : bot
        ? "Working"
        : "Typing";
    return (
      <>
        <span
          className="typing-name-list"
          data-tooltip={label}
          data-tooltip-overflow=""
        >
          {label}
        </span>
        <span>: {people.length}…</span>
      </>
    );
  }
  const visible = people.slice(0, limit);
  const extra = people.length - visible.length;
  const names = visible.map((person) => person.name);
  if (extra)
    names.push(
      ru ? `ещё ${extra}` : `${extra} ${extra === 1 ? "other" : "others"}`,
    );
  return (
    <>
      {names.map((name, index) => (
        <Fragment key={visible[index]?.id ?? "count"}>
          {index > 0 && (
            <span>{listSeparator(language, index, names.length)}</span>
          )}
          <span
            data-tooltip={active && index < visible.length ? name : undefined}
            data-tooltip-overflow={index < visible.length ? "" : undefined}
            className={
              index === visible.length ? "typing-count" : "typing-name-list"
            }
          >
            {name}
          </span>
        </Fragment>
      ))}
      <span> {verb[single ? 0 : 1]}…</span>
    </>
  );
}

export function EditorTypingLine({
  read,
  channelId,
  rootId,
  author,
  language,
}: {
  read: WorkspaceConnection["incomingTyping"];
  channelId: string;
  rootId?: string;
  author: TimelineAuthor;
  language: EntryLanguage;
}) {
  const view = useMemo(
    () => read({ channelId, rootId }),
    [read, channelId, rootId],
  );
  const ids = useSyncExternalStore(view.subscribe, view.snapshot);
  const people = ids.map((id) => {
    const person = author(id);
    return {
      id,
      name: person?.name || (language === "ru" ? "Кто-то" : "Someone"),
      bot: Boolean(person?.isBot),
    };
  });
  const humans = people.filter((person) => !person.bot);
  const bots = people.filter((person) => person.bot);
  const mixed = humans.length > 0 && bots.length > 0;
  const multiple = humans.length > 1 || bots.length > 1;
  const { row, limit } = useFittingNames<HTMLDivElement>(ids, author, language);
  return (
    <div
      ref={row}
      role="status"
      aria-atomic="true"
      className={
        isMobile ? "composer-typing composer-typing--above" : "composer-typing"
      }
      data-active={ids.length > 0 || undefined}
    >
      {(multiple ? [3, 1] : [1]).map((count) => (
        <div
          key={count}
          data-names={count}
          data-min-rem={count === 3 ? 29 : undefined}
          className="typing-line"
          aria-hidden={limit !== count || undefined}
        >
          <TypingGroup
            people={humans}
            language={language}
            limit={count}
            active={limit === count}
          />
          {mixed && <span>{" · "}</span>}
          <TypingGroup
            people={bots}
            language={language}
            limit={count}
            active={limit === count}
          />
        </div>
      ))}
      {limit === 0 && (
        <div className="typing-line">
          <TypingGroup people={humans} language={language} limit={0} />
          {mixed && <span>{" · "}</span>}
          <TypingGroup people={bots} language={language} limit={0} />
        </div>
      )}
    </div>
  );
}
