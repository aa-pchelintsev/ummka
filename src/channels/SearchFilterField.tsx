import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import { DirectoryChannelIcon } from "./DirectoryChannelIcon.tsx";
import { useAccountTimeZone } from "./display-preferences.ts";
import { PaneActionIcon } from "./PaneActionIcon.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { initials } from "./profile-initials.ts";
import type { SearchAccount } from "./SearchDialog.tsx";
import { SearchMark } from "./SearchMark.tsx";
import {
  appendSearchFilter,
  insertSearchValue,
  searchChannelValue,
  searchFilterAt,
} from "./search-conditions.ts";
import { searchCopy } from "./search-copy.ts";
import { searchDays } from "./search-days.ts";
import { nextSuggestionIndex } from "./suggestion-index.ts";

type SearchRoom = Awaited<
  ReturnType<SearchAccount["readSearchChannels"]>
>[number];
export type SearchRoomName = (room: SearchRoom) => string;

type Choice = {
  id: string;
  value: string;
  label: string;
  detail: string;
  room?: SearchRoom;
  icon?: ReactNode;
};
type Props = {
  account: SearchAccount;
  input: RefObject<HTMLInputElement | null>;
  closeChoices: RefObject<(() => boolean) | null>;
  teamId: string | null | undefined;
  terms: string;
  kind: "posts" | "files";
  pending: boolean;
  language: EntryLanguage;
  nameFormat: NameFormat;
  roomName: SearchRoomName;
  change: (terms: string) => void;
  close: () => void;
  recent: () => void;
  validation?: string;
  inlineClose: ReactNode;
  children: ReactNode;
};
function revealFeedback(target: HTMLElement) {
  const viewport = target.closest(".modal-scroll");
  const previous = viewport?.scrollTop;
  target.scrollIntoView?.({ block: "nearest" });
  return viewport?.scrollTop !== previous;
}

export function SearchFilterField({
  account,
  input,
  closeChoices,
  teamId,
  terms,
  kind,
  pending,
  language,
  nameFormat,
  roomName,
  change,
  close,
  recent,
  inlineClose,
  validation,
  children,
}: Props) {
  const text = searchCopy[language];
  const id = useId();
  const [caret, setCaret] = useState(terms.length);
  const [dismissed, setDismissed] = useState(false);
  const [composing, setComposing] = useState(false);
  const [index, setIndex] = useState(0);
  const completedWithEnter = useRef(false);
  const nextCaret = useRef<number | null>(null);
  const token = searchFilterAt(terms, caret);
  const key =
    !validation && !dismissed && !composing && !pending && teamId !== undefined
      ? token?.key
      : undefined;
  const prefix = token?.prefix ?? "";
  const directory = key === "from" || key === "in" || key === "channel";
  const date = key === "on" || key === "before" || key === "after";
  const completeDate =
    date &&
    caret === token?.end &&
    /^\d{4}-\d{2}-\d{2}$/.test(prefix) &&
    searchDays(prefix, prefix)[0] === prefix;
  const displayZone = useAccountTimeZone();
  const signedZone = useRef<{
    account: SearchAccount;
    displayZone?: string;
    value: string;
  }>(null);
  const request =
    (directory && teamId) || (date && !completeDate)
      ? JSON.stringify([teamId, key, prefix, token?.start])
      : null;
  const [reply, setReply] = useState<{
    request: string;
    rows: Choice[];
    failed?: boolean;
  } | null>(null);
  useEffect(() => {
    setReply(null);
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function read(): Promise<Choice[]> {
      if (key === "from" && teamId) {
        const people = await account.readSearchAuthors(teamId, prefix, signal);
        return people.map((person) => {
          const label = teammateName(person, nameFormat);
          return {
            id: person.id,
            value: person.username,
            label,
            detail: "@" + person.username,
            icon: (
              <ProfileAvatar
                profile={{
                  id: person.id,
                  lastPictureUpdate: person.lastPictureUpdate ?? null,
                }}
              >
                {initials(label)}
              </ProfileAvatar>
            ),
          };
        });
      }
      if ((key === "in" || key === "channel") && teamId) {
        const rooms = await account.readSearchChannels(teamId, prefix, signal);
        return rooms.map((room) => {
          const mark = room.deleteAt
            ? "archived"
            : ({ O: "public", P: "private", D: "direct", G: "group" } as const)[
                room.kind
              ];
          const direct = room.kind === "D" || room.kind === "G";
          return {
            id: room.id,
            value: searchChannelValue(room),
            label: room.displayName || room.name,
            room: direct ? room : undefined,
            detail: direct ? "" : "#" + room.name,
            icon: <DirectoryChannelIcon kind={mark} />,
          };
        });
      }
      const previous = signedZone.current;
      const zone =
        previous?.account === account && previous.displayZone === displayZone
          ? previous.value
          : await account.readSearchTimezone(signal);
      signal.throwIfAborted();
      signedZone.current = { account, displayZone, value: zone };
      const today = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(
        new Date(),
      );
      const format = new Intl.DateTimeFormat(language, {
        dateStyle: "full",
        timeZone: "UTC",
      });
      return searchDays(prefix, today).map((day) => ({
        id: day,
        value: day,
        label: format.format(new Date(day + "T12:00:00Z")),
        detail: day,
      }));
    }
    void read().then(
      (rows) => {
        if (!signal.aborted) {
          setIndex(0);
          setReply({ request, rows });
        }
      },
      () => {
        if (!signal.aborted) setReply({ request, rows: [], failed: true });
      },
    );
    return () => controller.abort();
  }, [
    request,
    key,
    teamId,
    prefix,
    account,
    nameFormat,
    language,
    displayZone,
  ]);
  const current = reply?.request === request ? reply : null;
  const exact =
    caret === token?.end &&
    (current?.rows.some(
      (row) => row.value.toLowerCase() === prefix.toLowerCase(),
    ) ||
      completeDate);
  const rows = exact ? [] : (current?.rows.slice(0, 6) ?? []);
  const activeOption = rows[index] ? id + "-" + index : undefined;
  const lookupNote =
    directory && teamId === null
      ? text.manualScope
      : current?.failed
        ? text.suggestionsFailed
        : current && !exact && !rows.length
          ? date
            ? text.invalidDate
            : text.noSuggestions
          : "";
  const note = validation || lookupNote;
  const feedbackId = activeOption ?? (note ? id + "-status" : undefined);
  useLayoutEffect(() => {
    if (!feedbackId) return;
    const feedback = document.getElementById(feedbackId);
    const scroll = feedback?.closest(".modal-scroll");
    if (!feedback || !scroll) return;
    const reveal = () => {
      if (document.activeElement === input.current) revealFeedback(feedback);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(scroll);
    observer.observe(feedback);
    return () => observer.disconnect();
  }, [feedbackId, input]);
  const hasChoices = rows.length > 0 || Boolean(lookupNote);
  useLayoutEffect(() => {
    closeChoices.current = () => {
      if (!hasChoices) return false;
      setDismissed(true);
      return true;
    };
    return () => {
      closeChoices.current = null;
    };
  }, [closeChoices, hasChoices]);
  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    input.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });
  function replace(value: string, position: number) {
    nextCaret.current = position;
    change(value);
    setCaret(position);
    setDismissed(false);
    input.current?.focus();
  }
  function apply(row: Choice) {
    if (!token) return;
    const updated = insertSearchValue(terms, token, row.value);
    replace(updated.terms, updated.caret);
  }
  function addFilter(filter: string) {
    const value = appendSearchFilter(terms, filter);
    replace(value, value.length);
  }
  const filters = [
    "from:",
    "in:",
    ...(kind === "files" ? ["ext:"] : []),
    "on:",
    "before:",
    "after:",
    ...(kind === "posts" ? ["-"] : []),
  ];
  const placeholder = kind === "files" ? text.fileInput : text.postInput;
  return (
    <>
      <div className="search-input-row">
        <div className="search-value">
          <SearchMark />
          <input
            ref={input}
            type="search"
            role="combobox"
            autoComplete="off"
            enterKeyHint="search"
            aria-label={placeholder}
            aria-invalid={Boolean(validation) || undefined}
            aria-describedby={validation ? id + "-status" : undefined}
            placeholder={placeholder}
            aria-expanded={rows.length > 0}
            aria-autocomplete="list"
            aria-controls={id}
            aria-activedescendant={activeOption}
            value={terms}
            readOnly={pending}
            onSelect={(e) => {
              const position = e.currentTarget.selectionStart ?? 0;
              if (position !== caret) {
                setCaret(position);
                setDismissed(false);
              }
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onChange={(e) => {
              change(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              setDismissed(false);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229 || composing) {
                if (e.key === "Enter") e.preventDefault();
                return;
              }
              if (e.key === "Enter") {
                if (e.repeat && completedWithEnter.current) {
                  e.preventDefault();
                  return;
                }
                completedWithEnter.current = false;
              }
              if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (!closeChoices.current?.()) close();
                return;
              }
              const next = nextSuggestionIndex(e.key, index, rows.length);
              if (next !== null) {
                e.preventDefault();
                if (next === index) {
                  const selected = document.getElementById(id + "-" + next);
                  if (selected) revealFeedback(selected);
                }
                setIndex(next);
              } else if (
                (e.key === "Enter" || e.key === "Tab") &&
                rows[index]
              ) {
                e.preventDefault();
                const selected = document.getElementById(id + "-" + index);
                if (e.repeat || (selected && revealFeedback(selected))) return;
                completedWithEnter.current = e.key === "Enter";
                apply(rows[index]);
              } else if (e.key === "ArrowDown" && !terms.trim()) {
                e.preventDefault();
                recent();
              }
            }}
          />
          {terms && (
            <button
              type="button"
              className="search-clear"
              disabled={pending}
              aria-label={text.clear}
              onClick={() => replace("", 0)}
            >
              <PaneActionIcon name="close" />
            </button>
          )}
        </div>
        <button
          type="submit"
          aria-label={text.run}
          title={text.run}
          disabled={pending || teamId === undefined}
        >
          <SearchMark />
          <span>{text.run}</span>
        </button>
        {inlineClose}
      </div>
      <div
        role="listbox"
        id={id}
        aria-label={text.suggestions}
        hidden={!rows.length}
        className="search-options"
      >
        {rows.map((row, i) => (
          <button
            type="button"
            role="option"
            aria-selected={i === index}
            tabIndex={-1}
            key={row.id}
            id={id + "-" + i}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => apply(row)}
          >
            {row.icon && <span className="search-option-mark">{row.icon}</span>}
            <span>{(row.room && roomName(row.room)) || row.label}</span>
            <small>{row.detail}</small>
          </button>
        ))}
      </div>
      <p
        id={id + "-status"}
        role="status"
        className="search-scope-note search-suggestion-status"
      >
        {note}
      </p>
      {children}
      <div className="search-hints">
        <span>{text.refine}</span>
        {filters
          .filter((f) => teamId !== null || (f !== "from:" && f !== "in:"))
          .map((f) => (
            <button
              type="button"
              key={f}
              disabled={pending}
              onClick={() => addFilter(f)}
            >
              {f === "-" ? text.excludedWord : f}
            </button>
          ))}
        <small>{text.keys}</small>
      </div>
    </>
  );
}
