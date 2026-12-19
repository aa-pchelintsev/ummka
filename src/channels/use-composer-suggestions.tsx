import {
  type KeyboardEvent,
  memo,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AutocompleteCommand,
  AutocompleteSuggestion,
} from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import { useCollectionRefreshVisibility } from "./CollectionReadNotice.tsx";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import {
  composerChannelTerm,
  composerMentionTerm,
  type MentionChoice,
  type MentionSection,
  mentionAvatarName,
  mentionChoiceCopy,
} from "./composer-mention-choices.ts";
import { DirectoryChannelIcon } from "./DirectoryChannelIcon.tsx";
import { DraftFileIcon } from "./DraftFileIcon.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import { AvatarPortrait, ProfileAvatar } from "./ProfileAvatar.tsx";
import { initials } from "./profile-initials.ts";
import { nextSuggestionIndex } from "./suggestion-index.ts";
import {
  type ChannelChoice,
  channelChoiceCopy,
  useComposerChannelChoices,
} from "./use-composer-channel-choices.ts";
import {
  type ComposerMentionSource,
  useComposerMentionChoices,
} from "./use-composer-mention-choices.ts";
import { currentBadge } from "./use-own-presence.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./draft-command-suggestions.css";
import "./composer-mention.css";

export type { ComposerMentionSource };

export type ComposerCommandSource = {
  teamId: string;
  catalog: readonly AutocompleteCommand[] | null;
  read: WorkspaceConnection["readCommandSuggestions"];
};

type Input = { message: string; start: number; end: number };
type Hint = { title: string; description: string };
type Option = Hint & {
  hint?: string;
  completion: string;
  /** The completion replaces the text from here to the caret. */
  from: number;
  mention?: MentionChoice;
  channel?: ChannelChoice;
};

const copy = {
  en: {
    list: "Composer suggestions",
    pending: "Searching for people…",
    refresh: "Updating suggestions…",
    empty: "No matches.",
    error: "Couldn’t load suggestions.",
    retry: "Retry",
    disconnected: "Connect to search for people.",
    missing: (trigger: string) => `Command “${trigger}” was not found.`,
    offline: "Argument suggestions will be available when you’re back online.",
  },
  ru: {
    list: "Подсказки редактора",
    pending: "Ищем адресатов…",
    refresh: "Обновляем подсказки…",
    empty: "Адресаты не найдены.",
    error: "Не удалось загрузить подсказки.",
    retry: "Повторить",
    disconnected: "Для поиска адресатов нужна связь.",
    missing: (trigger: string) => `Команды «${trigger}» нет.`,
    offline: "Варианты аргументов — когда вернётся связь.",
  },
};
const noOptions: readonly Option[] = [];
const sectionOrder: readonly MentionSection[] = [
  "members",
  "groups",
  "special",
  "outside",
];

function fieldInput(field: HTMLTextAreaElement): Input {
  return {
    message: field.value,
    start: field.selectionStart,
    end: field.selectionEnd,
  };
}

// A punctuation mark already to the right of a picked channel belongs to prose.
// Map it through this textarea edit, whose unchanged suffix begins at the caret.
function moveChannelSeparator(
  previous: string,
  value: string,
  caret: number,
  addressEnd: number,
  separator: number,
) {
  const delta = value.length - previous.length;
  if (caret - delta <= separator) return separator + delta;
  let at = addressEnd;
  while (at <= separator && at < caret && previous[at] === value[at]) at++;
  if (at > separator) return separator;
  const right = value.slice(at);
  let editEnd = caret;
  while (
    editEnd > at &&
    editEnd - delta > at &&
    previous[editEnd - delta - 1] === value[editEnd - 1]
  )
    editEnd--;
  const restyledDash =
    /^\p{Pd}+$/u.test(previous.slice(at, editEnd - delta).trim()) &&
    /^\p{Pd}+$/u.test(value.slice(at, editEnd).trim());
  const editsSlug =
    at < caret && !restyledDash && /^[-_]+(?:[a-z0-9]|$)/i.test(right);
  if (/^\p{P}/u.test(right) && !editsSlug) return at;
  return undefined;
}

// /invite parses space-separated arguments. Match only a username argument at the caret.
function inviteRecipient(
  before: string,
): ReturnType<typeof composerMentionTerm> {
  if (!/^\/invite /iu.test(before) || /[\r\n]/u.test(before)) return null;
  const from = before.lastIndexOf(" ") + 1;
  const match = /^[@＠]([\p{L}\p{M}\p{N}._:-]{0,64})$/u.exec(
    before.slice(from),
  );
  return match && { from, term: match[1].toLowerCase() };
}

function sample(
  trigger: string,
  hint: string | undefined,
  description: string,
): Hint {
  return { title: hint ? `${trigger} ${hint}` : trigger, description };
}

/**
 * Suggestions for the text before the caret: slash commands at the start of a
 * draft, people and groups after @ elsewhere. Both share one list, keyboard
 * navigation and completion.
 */
export function useComposerSuggestions({
  commands: source,
  mentions,
  edited = false,
  location,
  field,
  language,
  online,
  enabled,
  message,
  change,
  sessionIssue,
}: {
  commands?: ComposerCommandSource;
  mentions?: ComposerMentionSource;
  /** Completion edits a saved post, which doesn't notify anyone. */
  edited?: boolean;
  location: { channelId: string; rootId?: string };
  field: RefObject<HTMLTextAreaElement | null>;
  language: EntryLanguage;
  online: boolean;
  enabled: boolean;
  message: string;
  change: (message: string) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const catalog = source?.catalog ?? null;
  const teamId = source?.teamId;
  const read = source?.read;
  const { channelId, rootId } = location;
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);
  const completedWithEnter = useRef(false);
  const [pickedMention, setPickedMention] = useState<{
    from: number;
    text: string;
    separator?: number;
  } | null>(null);
  const current = useRef<Input | null>(null);
  const request = useRef<AbortController | null>(null);
  const selection = useRef<{ node: HTMLTextAreaElement; input: Input }>(null);
  const [input, setInput] = useState<Input | null>(null);
  const [cursor, setCursor] = useState<string | number>(0);
  const [response, setResponse] = useState<{
    input: Input;
    signal: AbortSignal;
    rows: AutocompleteSuggestion[] | null;
  } | null>(null);

  const eligible =
    enabled && input?.message === message && input.start === input.end
      ? input
      : null;
  const beforeCaret = eligible?.message.slice(0, eligible.start) ?? "";
  // Text that starts with a slash is a command while commands are available.
  const commandText =
    source !== undefined && eligible?.message.startsWith("/") === true;
  const slash =
    commandText && beforeCaret.startsWith("/") && !/[\r\n]/u.test(beforeCaret);
  const split = beforeCaret.search(/\s/u);
  const argumentsStarted = slash && split >= 0;
  const trigger = (split < 0 ? beforeCaret : beforeCaret.slice(0, split))
    .slice(1)
    .toLowerCase();
  const commands = useMemo(
    () =>
      catalog
        ?.filter(
          (row): row is AutocompleteCommand & { trigger: string } =>
            row.autoComplete === true && Boolean(row.trigger),
        )
        .sort((a, b) => a.trigger.localeCompare(b.trigger, "en")),
    [catalog],
  );
  const command = commands?.find((entry) => entry.trigger === trigger);
  const query =
    argumentsStarted && trigger && online && (command || catalog === null)
      ? beforeCaret
      : null;
  const commandResponse =
    query && response?.input === eligible && !response.signal.aborted
      ? response
      : null;
  const rows = commandResponse?.rows;
  // The server owns argument suggestions, including plugin overrides of /invite.
  // Built-in /invite returns a successful empty list for a username argument.
  const inviteArgument = useMemo(
    () => (query ? inviteRecipient(query) : null),
    [query],
  );
  const recipient =
    mentions && !command?.id && rows?.length === 0 ? inviteArgument : null;
  const mentionable = Boolean(mentions) && !commandText;
  const hasChannels = Boolean(mentions?.channels);
  const delayedChannels = mentions?.channels?.delayed === true;
  const terms = useMemo(() => {
    if (recipient) return { kind: "mention", term: recipient } as const;
    if (!mentionable || !eligible) return null;
    // A valid @ term cannot contain a tilde. If both would match, @ is later.
    const person = composerMentionTerm(eligible.message, eligible.start);
    const channel =
      !person &&
      hasChannels &&
      composerChannelTerm(eligible.message, eligible.start);
    const term = channel || person;
    if (!term || (channel && delayedChannels && term.term.length < 2))
      return null;
    if (
      pickedMention?.from === term.from &&
      eligible.message.startsWith(pickedMention.text, term.from)
    ) {
      const end = term.from + pickedMention.text.length;
      if (
        channel
          ? (pickedMention.separator !== undefined &&
              eligible.start > pickedMention.separator) ||
            !/^[a-z0-9_-]+$/i.test(eligible.message.slice(end, eligible.start))
          : pickedMention.text.endsWith(" ") || eligible.start === end
      )
        return null;
    }
    return { kind: channel ? "channel" : "mention", term } as const;
  }, [
    recipient,
    mentionable,
    eligible,
    pickedMention,
    hasChannels,
    delayedChannels,
  ]);
  const mentionTerm = terms?.kind === "mention" ? terms.term : null;
  const channelTerm = terms?.kind === "channel" ? terms.term : null;
  const mentioned = useComposerMentionChoices({
    source: mentions,
    term: mentionTerm?.term ?? null,
    online,
    edited,
    peopleOnly: Boolean(recipient),
    language,
    sessionIssue,
  });
  const channels = useComposerChannelChoices(
    mentions,
    channelTerm?.term ?? null,
    online,
    language,
    sessionIssue,
  );
  const suggestions = channelTerm ? channels : mentioned;

  const issue = useEffectEvent((error: unknown) => {
    const problem = workspaceFailure(error, "network");
    if (problem === "session" || problem === "unauthorized")
      sessionIssue(problem);
  });
  useEffect(() => {
    if (!read || !teamId || !eligible || !query) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      if (signal.aborted) return;
      void read({ teamId, channelId, rootId, userInput: query }, signal).then(
        (rows) => {
          if (!signal.aborted && current.current === eligible)
            setResponse({ input: eligible, signal, rows });
        },
        (error: unknown) => {
          if (signal.aborted || current.current !== eligible) return;
          issue(error);
          setResponse({ input: eligible, signal, rows: null });
        },
      );
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (request.current === controller) request.current = null;
    };
  }, [eligible, read, query, teamId, channelId, rootId]);

  const channelOptions = useMemo(
    () =>
      channelTerm
        ? channels.choices.map((channel) => ({
            title: channel.displayName,
            description: "~" + channel.name,
            completion: "~" + channel.name,
            from: channelTerm.from,
            channel,
          }))
        : noOptions,
    [channelTerm, channels.choices],
  );
  let options = noOptions;
  let hint: Hint | undefined;
  let missing = "";
  if (slash && !argumentsStarted && commands) {
    options = commands
      .filter((entry) => entry.trigger.startsWith(trigger))
      .map((entry) => ({
        title: `/${entry.trigger}`,
        completion: `/${entry.trigger}`,
        from: 0,
        hint: entry.autoCompleteHint,
        description: entry.autoCompleteDesc ?? "",
      }));
    if (!options.length) missing = beforeCaret;
  } else if (argumentsStarted && !recipient) {
    const name = `/${trigger}`;
    if (!command && commands) missing = name;
    else if (!online && command) {
      hint = sample(
        name,
        command.autoCompleteHint,
        [command.autoCompleteDesc, copy[language].offline]
          .filter(Boolean)
          .join(". "),
      );
    } else {
      options =
        rows
          ?.filter((row) => row.suggestion)
          .map((row) => ({
            title: `${name} ${row.suggestion}`,
            completion: `/${row.complete}`,
            from: 0,
            hint: row.hint,
            description: row.description ?? "",
          })) ?? noOptions;
      const free = !options.length && rows?.find((row) => !row.suggestion);
      if (free)
        hint = sample(
          name,
          free.hint,
          free.description || command?.autoCompleteDesc || "",
        );
    }
  } else if (channelTerm) {
    options = channelOptions;
  } else if (mentionTerm) {
    options = mentioned.choices.map((choice) => ({
      title: `@${choice.handle}`,
      completion: `@${choice.handle}`,
      from: mentionTerm.from,
      description: choice.name,
      mention: choice,
    }));
  }

  const refreshing = useCollectionRefreshVisibility(
    suggestions.pending && options.length > 0,
  );
  function mentionNotice() {
    if (!terms) return;
    if (suggestions.failed) return "error";
    if (options.length) return refreshing ? "refresh" : undefined;
    if (!online) return "disconnected";
    return suggestions.pending ? "pending" : "empty";
  }
  const notice = mentionNotice();
  const noticeCopy =
    channelTerm &&
    notice &&
    (notice === "pending" || notice === "disconnected" || notice === "empty")
      ? channelChoiceCopy[language][notice]
      : notice && copy[language][notice];
  const dismissClipped = useEffectEvent(dismiss);
  const popupKind =
    options.length || notice
      ? terms
        ? "mentions"
        : "choices"
      : hint
        ? "hint"
        : missing
          ? "missing"
          : null;
  useLayoutEffect(() => {
    if (!popupKind) return;
    const panel = popup.current;
    const editor = field.current?.closest(".draft-box, .own-post-editor");
    const viewport = editor?.closest(
      ".channels-pane-body, .channels-conversation",
    );
    if (!panel || !editor || !viewport) return;
    const panes = viewport.closest(".channels-panes");
    const history = viewport.querySelector(
      ":scope > .channels-conversation-body",
    );
    const scroll = editor.closest(".timeline-scroll");
    const draft = editor.closest<HTMLElement>(".draft-wrap");
    const update = () => {
      const area = viewport.getBoundingClientRect();
      const bounds = scroll?.getBoundingClientRect() ?? area;
      const clip = panes?.getBoundingClientRect() ?? area;
      const top = Math.max(
        0,
        area.top,
        clip.top,
        bounds.top,
        history?.getBoundingClientRect().top ?? area.top,
      );
      const edge = Math.min(
        window.innerHeight,
        area.bottom,
        clip.bottom,
        bounds.bottom,
      );
      const box = editor.getBoundingClientRect();
      const anchor = box.top - 4;
      const above = anchor - top;
      const below = Math.max(0, edge - box.bottom - 4);
      const minimum = Math.min(60, Math.max(0, edge - top));
      // In a short pane the box may start above the visible area. Escape
      // its scroll clip and leave the typing surface free on either side.
      if (
        draft &&
        field.current &&
        (draft.style.overflowY === "auto" || above < minimum)
      ) {
        const input = field.current.getBoundingClientRect();
        if (draft.style.overflowY === "auto") {
          const visible = draft.getBoundingClientRect();
          if (
            input.top < Math.max(top, visible.top) - 1 ||
            input.bottom > Math.min(edge, visible.bottom) + 1
          ) {
            dismissClipped();
            return;
          }
        }
        const before = Math.max(0, Math.min(edge, input.top - 4) - top);
        const after = Math.max(0, edge - Math.max(top, input.bottom + 4));
        const up = before > after;
        panel.dataset.placement = "field";
        panel.style.setProperty("--draft-command-left", `${box.left}px`);
        // Leave the remove and send buttons available for taps and swipes.
        const actions = !up && draft.style.overflowY === "auto" ? 64 : 0;
        panel.style.setProperty(
          "--draft-command-width",
          `${Math.max(0, box.width - actions)}px`,
        );
        panel.style.setProperty(
          "--draft-command-top",
          `${up ? top + before : edge - after}px`,
        );
        panel.style.setProperty(
          "--draft-command-space",
          `${Math.min(270, Math.max(before, after))}px`,
        );
        panel.style.setProperty("--draft-command-shift", up ? "-100%" : "0px");
        return;
      }
      // An editor inside history can sit near the top. The list then opens
      // below it when there is more room there. Reserve space for results
      // from the start so the loading notice and the rows share one side.
      if (editor.matches(".own-post-editor") && above < 160 && below > above) {
        panel.dataset.placement = "below";
        panel.style.setProperty("--draft-command-space", `${below}px`);
        panel.style.setProperty("--draft-command-shift", "0px");
        return;
      }
      delete panel.dataset.placement;
      const bottom = Math.min(edge, Math.max(top + minimum, anchor));
      panel.style.setProperty(
        "--draft-command-space",
        `${Math.max(0, bottom - top)}px`,
      );
      panel.style.setProperty("--draft-command-shift", `${bottom - anchor}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    if (scroll) observer.observe(scroll);
    if (draft) observer.observe(draft);
    if (field.current) observer.observe(field.current);
    if (panes) observer.observe(panes);
    observer.observe(editor);
    const onScroll = (event: Event) => {
      if (event.target !== panel) update();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", update);
    };
  }, [field, popupKind]);

  function optionCursor(option: Option, index: number) {
    if (option.channel) return option.channel.id;
    return option.mention
      ? `${option.mention.section}:${option.completion}`
      : index;
  }
  const selected =
    typeof cursor === "number"
      ? Math.min(cursor, options.length - 1)
      : options.length
        ? Math.max(
            0,
            options.findIndex(
              (option, i) => optionCursor(option, i) === cursor,
            ),
          )
        : -1;
  const activeChannel = options[selected]?.channel?.id;
  useLayoutEffect(() => {
    if (activeChannel && cursor !== activeChannel) setCursor(activeChannel);
  }, [activeChannel, cursor]);
  const listId = `${id}-commands`;
  const hintId = `${id}-hint`;
  const optionId = (index: number) => `${listId}-${index}`;
  const activeId = selected >= 0 ? optionId(selected) : undefined;
  // A signed response can insert sections above the current keyboard choice.
  const layout = options
    .map(
      (option) =>
        option.channel?.section ?? option.mention?.section ?? "command",
    )
    .join("|");
  useLayoutEffect(() => {
    if (!eligible || !layout) return;
    const list = popup.current;
    const row = activeId && list?.ownerDocument.getElementById(activeId);
    if (!list || !row) return;
    const reveal = () => {
      const viewport = list.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      const heading = row.parentElement?.querySelector(
        ":scope > .composer-mention__heading",
      );
      const headingHeight = heading?.getBoundingClientRect().height ?? 0;
      list.scrollTop +=
        Math.min(
          0,
          bounds.top - headingHeight - viewport.top - list.clientTop,
        ) || Math.max(0, bounds.bottom - viewport.bottom);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeId, eligible, layout]);
  const missingText = missing ? copy[language].missing(missing) : "";

  function retain(next: Input | null) {
    const prior = current.current;
    if (
      prior?.message === next?.message &&
      prior?.start === next?.start &&
      prior?.end === next?.end
    )
      return;
    request.current?.abort();
    current.current = next;
    setInput(next);
    setCursor(0);
  }
  function dismiss() {
    retain(null);
  }
  function trackEdit(value: string, editEnd: number) {
    if (pickedMention && value !== message) {
      // An edit before the completion shifts the whole unchanged suffix,
      // including any punctuation that was present when the channel was picked.
      const delta = value.length - message.length;
      const from = pickedMention.from + delta;
      if (
        delta !== 0 &&
        editEnd <= from &&
        value.endsWith(message.slice(pickedMention.from))
      ) {
        setPickedMention({
          ...pickedMention,
          from,
          separator:
            pickedMention.separator === undefined
              ? undefined
              : pickedMention.separator + delta,
        });
      } else if (!value.startsWith(pickedMention.text, pickedMention.from)) {
        setPickedMention(null);
      } else if (pickedMention.separator !== undefined) {
        const separator = moveChannelSeparator(
          message,
          value,
          editEnd,
          pickedMention.from + pickedMention.text.length,
          pickedMention.separator,
        );
        if (separator !== pickedMention.separator)
          setPickedMention({ ...pickedMention, separator });
      }
    }
  }
  function type(node: HTMLTextAreaElement) {
    const value = node.value;
    trackEdit(value, node.selectionStart);
    const commandInput = source && value.startsWith("/");
    // Android keyboards can keep the current word composing until a tap.
    // Keep mention results available while the IME owns keyboard events.
    if (
      enabled &&
      (commandInput
        ? !composing.current ||
          (mentions && inviteRecipient(value.slice(0, node.selectionStart)))
        : mentions && /[@＠~]/u.test(value))
    )
      retain(fieldInput(node));
    else dismiss();
  }
  function select(node: HTMLTextAreaElement) {
    // WKWebView can report selection on the previous DOM value while React
    // is committing a completion. A caret event doesn't replace the draft.
    if (current.current?.message === node.value) type(node);
  }
  function composition(node: HTMLTextAreaElement, active: boolean) {
    composing.current = active;
    type(node);
  }
  function choose(option: Option) {
    const node = field.current;
    if (
      !eligible ||
      current.current !== eligible ||
      !node ||
      node !== document.activeElement ||
      node.value !== eligible.message ||
      node.selectionStart !== eligible.start ||
      node.selectionEnd !== eligible.end
    )
      return;
    const beforeClosingMarkup = terms?.term.closesMarkup;
    const beforePunctuation =
      option.channel && /^\p{P}/u.test(node.value.slice(eligible.start));
    const completion =
      beforeClosingMarkup ||
      beforePunctuation ||
      option.completion.endsWith(" ")
        ? option.completion
        : `${option.completion} `;
    const caret = option.from + completion.length;
    let prefix = node.value.slice(0, option.from);
    let suffix = node.value.slice(eligible.start);
    if (terms?.term.underscores && option.completion.endsWith("_")) {
      // Any enclosing underscore can consume the raw username's last character.
      for (const { open, close, width } of terms.term.underscores) {
        const stars = "*".repeat(width);
        prefix = prefix.slice(0, open) + stars + prefix.slice(open + width);
        suffix = suffix.slice(0, close) + stars + suffix.slice(close + width);
      }
    }
    if (recipient) suffix = suffix.replace(/^[\p{L}\p{M}\p{N}._:-]* ?/u, "");
    else if (
      option.channel &&
      completion.endsWith(" ") &&
      suffix.startsWith(" ")
    )
      suffix = suffix.slice(1);
    const next = {
      message: prefix + completion + suffix,
      start: caret,
      end: caret,
    };
    if (option.mention || option.channel)
      setPickedMention({
        from: option.from,
        text: option.channel ? option.completion : completion,
        separator: beforePunctuation
          ? option.from + option.completion.length
          : undefined,
      });
    selection.current = { node, input: next };
    retain(next);
    change(next.message);
  }
  useLayoutEffect(() => {
    const next = selection.current;
    if (!next || next.input.message !== message) return;
    selection.current = null;
    if (next.node === field.current && document.activeElement === next.node)
      next.node.setSelectionRange(next.input.start, next.input.end);
  });
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.defaultPrevented ||
      composing.current ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return true;
    if (event.key === "Enter" && event.repeat && completedWithEnter.current) {
      event.preventDefault();
      return true;
    }
    if (event.key === "Enter") completedWithEnter.current = false;
    if (event.key === "Tab") {
      if (event.shiftKey && retryButton.current) {
        event.preventDefault();
        retryButton.current.focus();
        return true;
      }
      dismiss();
      return false;
    }
    if (
      event.key === "Escape" &&
      (options.length ||
        hint ||
        missing ||
        (query && !commandResponse) ||
        notice ||
        (terms && suggestions.pending))
    ) {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return true;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return false;
    const awaitingInviteSuggestion =
      inviteArgument &&
      (!commandResponse || (recipient && suggestions.pending));
    if (
      event.key === "Enter" &&
      (selected >= 0 || awaitingInviteSuggestion || (slash && event.repeat))
    ) {
      event.preventDefault();
      if (!event.repeat && selected >= 0) {
        completedWithEnter.current = true;
        choose(options[selected]);
      }
      return true;
    }
    if (selected < 0) return false;
    const index = nextSuggestionIndex(event.key, selected, options.length);
    if (index === null) return false;
    event.preventDefault();
    setCursor(optionCursor(options[index], index));
    return true;
  }

  // A reused row must complete against the latest committed text and caret.
  const chooseRef = useRef(choose);
  useLayoutEffect(() => {
    chooseRef.current = choose;
  });
  function renderOption(option: Option, index: number) {
    const mention = option.mention;
    const presence =
      mention?.kind === "person"
        ? currentBadge(mentions?.presence?.get(mention.person.id))
        : undefined;
    const shown = presence === "invisible" ? "offline" : presence;
    return (
      <SuggestionOption
        key={optionCursor(option, index)}
        option={option}
        id={optionId(index)}
        selected={selected === index}
        language={language}
        shown={shown}
        choose={chooseRef}
      />
    );
  }
  function renderSection(section: MentionSection | ChannelChoice["section"]) {
    const rows = options.flatMap((option, index) =>
      (option.channel?.section ?? option.mention?.section) === section
        ? [index]
        : [],
    );
    if (!rows.length) return null;
    const title =
      section === "mine" || section === "other"
        ? channelChoiceCopy[language][section]
        : mentionChoiceCopy[language].sections[section];
    return (
      // biome-ignore lint/a11y/useSemanticElements: A listbox section groups options, independent of form controls.
      <div
        key={section}
        className="composer-mention__section"
        role="group"
        aria-label={title}
      >
        <div className="composer-mention__heading" aria-hidden="true">
          {title}
        </div>
        {rows.map((index) => renderOption(options[index], index))}
      </div>
    );
  }

  return {
    dismiss,
    blur: (event: { relatedTarget: EventTarget | null }) => {
      if (!retryButton.current || event.relatedTarget !== retryButton.current)
        dismiss();
    },
    type,
    trackEdit,
    select,
    composition,
    keyDown,
    fieldProps: {
      "aria-autocomplete":
        (source || mentions) && enabled ? ("list" as const) : undefined,
      "aria-controls": options.length ? listId : undefined,
      "aria-activedescendant": activeId,
      "aria-describedby": hint || missing || notice ? hintId : undefined,
    },
    panel: (
      <>
        {!terms && options.length > 0 && (
          <div
            className="draft-command-popup draft-command-list"
            ref={popup}
            id={listId}
            role="listbox"
            aria-label={copy[language].list}
          >
            {options.map(renderOption)}
          </div>
        )}
        {terms && (options.length > 0 || notice) && (
          <div
            className="draft-command-popup draft-command-list composer-mention"
            ref={popup}
          >
            {options.length > 0 && (
              <div id={listId} role="listbox" aria-label={copy[language].list}>
                {(channelTerm
                  ? (["mine", "other"] as const)
                  : sectionOrder
                ).map(renderSection)}
              </div>
            )}
            {notice && (
              <div id={hintId} className="composer-mention__notice">
                <PanelState
                  quiet
                  variant={notice === "disconnected" ? "offline" : notice}
                  message={noticeCopy ?? ""}
                  action={
                    notice === "error" && (
                      <PanelRetry
                        ref={retryButton}
                        onPointerDown={(event) => event.preventDefault()}
                        onBlur={(event) => {
                          if (event.relatedTarget !== field.current) dismiss();
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.preventDefault();
                            event.stopPropagation();
                            field.current?.focus();
                            dismiss();
                          }
                        }}
                        onClick={() => {
                          field.current?.focus({ preventScroll: true });
                          suggestions.retry();
                        }}
                      >
                        {copy[language].retry}
                      </PanelRetry>
                    )
                  }
                />
              </div>
            )}
          </div>
        )}
        {hint && (
          <div
            className="draft-command-popup draft-command-hint"
            ref={popup}
            id={hintId}
          >
            <span className="draft-command-title">{hint.title}</span>
            <span className="draft-command-description">
              {hint.description}
            </span>
          </div>
        )}
        {missingText && (
          <div
            className="draft-command-popup draft-command-hint draft-command-missing"
            ref={popup}
            id={hintId}
          >
            <DraftFileIcon name="failure" />
            <span>{missingText}</span>
          </div>
        )}
        {(source || mentions) && (
          <span className="draft-announcement" role="status">
            {noticeCopy ?? missingText}
          </span>
        )}
      </>
    ),
  };
}

const SuggestionOption = memo(function SuggestionOption({
  option,
  id,
  selected,
  language,
  shown,
  choose,
}: {
  option: Option;
  id: string;
  selected: boolean;
  language: EntryLanguage;
  shown: ReturnType<typeof currentBadge>;
  choose: RefObject<(option: Option) => void>;
}) {
  const mention = option.mention;
  return (
    <button
      type="button"
      className={
        option.channel
          ? "draft-command-option composer-mention__option composer-channel__option"
          : mention
            ? "draft-command-option composer-mention__option"
            : "draft-command-option"
      }
      id={id}
      aria-describedby={mention?.kind === "person" ? `${id}-status` : undefined}
      role="option"
      tabIndex={-1}
      aria-selected={selected}
      aria-label={[
        [option.title, option.hint].filter(Boolean).join(" "),
        option.description,
        option.channel && channelChoiceCopy[language][option.channel.kind],
        shown && workspaceCopy[language].presence[shown],
      ]
        .filter(Boolean)
        .join(". ")}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => choose.current(option)}
    >
      {option.channel && <DirectoryChannelIcon kind={option.channel.kind} />}
      {mention && (
        <AvatarPortrait
          className="composer-mention__avatar"
          data-kind={mention.kind}
          presence={shown}
          aria-hidden="true"
        >
          {mention.kind === "person" ? (
            <ProfileAvatar
              profile={{
                id: mention.person.id,
                lastPictureUpdate: mention.person.lastPictureUpdate ?? null,
              }}
            >
              {initials(mentionAvatarName(mention.person))}
            </ProfileAvatar>
          ) : (
            <MentionGlyph kind={mention.kind} />
          )}
        </AvatarPortrait>
      )}
      <span className="draft-command-title">
        {mention?.kind === "person" ? (
          <CustomStatusName
            person={mention.person}
            language={language}
            descriptionId={`${id}-status`}
          >
            {option.title}
          </CustomStatusName>
        ) : (
          option.title
        )}
        {option.hint && (
          <span className="draft-command-args"> {option.hint}</span>
        )}
      </span>
      {option.description && (
        <span className="draft-command-description">{option.description}</span>
      )}
    </button>
  );
});

function MentionGlyph({ kind }: { kind: "group" | "special" }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {kind === "group" ? (
        <path d="M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.6-3.4 3.2-5.5 6.5-5.5s5.9 2.1 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.8c1.9.7 3.2 2.5 3.5 5.2" />
      ) : (
        <path d="M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm0 0v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1" />
      )}
    </svg>
  );
}
