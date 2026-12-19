import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { prefersActionSheet } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { StandardEmojiTone } from "../mattermost/standard-emoji-picker.ts";
import {
  type ComposerEmojiHistoryAccount,
  composerEmojiHistory,
} from "./composer-emoji-history.ts";
import {
  type ComposerEmojiToneAccount,
  composerEmojiTone,
  toneIsSaving,
  toneNeedsVerification,
} from "./composer-emoji-tone.ts";
import { EmojiCategoryNav } from "./EmojiCategoryNav.tsx";
import {
  AnchoredEmojiPalette,
  EmojiPaletteDialog,
} from "./EmojiPaletteDialog.tsx";
import { EmojiToneControls, emojiToneMessages } from "./EmojiToneControls.tsx";
import {
  type EmojiCell,
  type EmojiGridEntry,
  type EmojiGridGroup,
  type EmojiGridPosition,
  emojiCell,
  emojiFindCell,
  emojiGridLayout,
  emojiGroupAt,
  emojiKey,
  emojiMove,
  emojiPosition,
  emojiScrollTop,
  emojiWindow,
} from "./emoji-grid-layout.ts";
import {
  type EmojiCatalogAccount,
  openEmojiPaletteResults,
} from "./emoji-palette-results.ts";
import type { EmojiInsertion } from "./use-composer-tools.ts";
import { useImageAddress } from "./use-image-address.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type ComposerEmojiAccount = EmojiCatalogAccount &
  Pick<WorkspaceConnection, "lifetime" | "imageSources"> &
  ComposerEmojiHistoryAccount &
  ComposerEmojiToneAccount;

const labels = {
  en: {
    title: "Insert emoji",
    close: "Close",
    search: "Find emoji by name",
    clear: "Clear search",
    standard: "Standard",
    recent: "Recent",
    recentEmpty: "Emoji you use will appear here.",
    custom: "Custom",
    customEmpty: "No custom emoji.",
    categories: "Emoji categories",
    groups: {
      "smileys-emotion": "Smileys and emotion",
      "people-body": "People and gestures",
      "animals-nature": "Animals and nature",
      "food-drink": "Food and drink",
      "travel-places": "Travel and places",
      activities: "Activities",
      objects: "Objects",
      symbols: "Symbols",
      flags: "Flags",
    },
    results: "Search results",
    problem: "Couldn’t load server emoji.",
    retry: "Retry",
    localProblem: "Couldn’t load standard emoji.",
    noResults: "No emoji found.",
    noResultsHelp:
      "Check the spelling or search for a different name, such as fire or tada.",
  },
  ru: {
    title: "Вставить эмодзи",
    close: "Закрыть",
    search: "Найти эмодзи по имени",
    clear: "Очистить поиск",
    standard: "Стандартные",
    recent: "Недавние",
    recentEmpty: "Здесь появятся использованные эмодзи",
    custom: "Свои",
    customEmpty: "На сервере пока нет своих эмодзи",
    categories: "Разделы эмодзи",
    groups: {
      "smileys-emotion": "Смайлы и эмоции",
      "people-body": "Люди и жесты",
      "animals-nature": "Животные и природа",
      "food-drink": "Еда и напитки",
      "travel-places": "Места и погода",
      activities: "Праздники и занятия",
      objects: "Предметы",
      symbols: "Символы",
      flags: "Флаги",
    },
    results: "Результаты поиска",
    problem: "Не загрузились эмодзи сервера.",
    retry: "Повторить",
    localProblem: "Не загрузились стандартные эмодзи.",
    noResults: "Эмодзи не найдены.",
    noResultsHelp:
      "Проверьте написание или попробуйте другое имя, например fire или tada.",
  },
};

function EmojiFace({
  entry,
  account,
  tile,
}: {
  entry: EmojiGridEntry;
  account: ComposerEmojiAccount;
  tile?: boolean;
}) {
  if (entry.kind === "standard") return entry.glyph;
  return <ServerEmojiFace account={account} id={entry.id} tile={tile} />;
}

function sizeEmojiTile(image: HTMLImageElement | null) {
  if (!image?.naturalWidth || !image.naturalHeight) return;
  const ratio = image.naturalWidth / image.naturalHeight;
  image.style.setProperty(
    "--emoji-fit-width",
    String(Math.min(ratio, Math.sqrt(ratio))),
  );
  image.style.setProperty(
    "--emoji-source-limit",
    `${2 * image.naturalWidth}px`,
  );
}

export function ServerEmojiFace({
  account,
  id,
  tile,
}: {
  account: Pick<ComposerEmojiAccount, "imageSources" | "lifetime">;
  id: string;
  tile?: boolean;
}) {
  const source = useMemo(() => ({ kind: "emoji" as const, id }), [id]);
  const {
    target: face,
    address,
    signal,
  } = useImageAddress(
    account.imageSources,
    source,
    account.lifetime,
    Boolean(tile),
  );
  const [failed, setFailed] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const url = address?.url !== failed ? address?.url : undefined;
  return (
    <span className="composer-emoji-image" ref={face}>
      {url && (
        <img
          alt=""
          key={`${url}:${attempt}`}
          src={url}
          onError={async () => {
            const result =
              signal && (await address?.result(signal).catch(() => undefined));
            if (signal?.aborted) return;
            // Native 503 means the protocol queue filled before this GET started.
            if (result?.status === 503) setAttempt((value) => value + 1);
            else setFailed(url);
          }}
          ref={tile ? sizeEmojiTile : undefined}
          onLoad={
            tile
              ? ({ currentTarget }) => sizeEmojiTile(currentTarget)
              : undefined
          }
        />
      )}
    </span>
  );
}

type StandardCatalog = typeof import("../mattermost/standard-emoji.ts") &
  typeof import("../mattermost/standard-emoji-picker.ts");
let standardCatalog: StandardCatalog | undefined;
type CellKey = { group: string; key: string };
const emptyEntries: readonly never[] = [];
const navigationKeys = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
]);

export function ComposerEmojiPicker({
  account,
  anchor,
  keyboard,
  language,
  online,
  close,
  reaction,
  anchored = false,
  title,
}: {
  account: ComposerEmojiAccount;
  anchor: HTMLButtonElement;
  keyboard: boolean;
  language: EntryLanguage;
  online: boolean;
  close: (choice?: EmojiInsertion) => boolean;
  title?: string;
  anchored?: boolean;
  reaction?: {
    title: string;
    searchable: readonly Extract<EmojiGridEntry, { kind: "custom" }>[];
    busy: boolean;
    limit?: { title: string; detail: string };
    issue?: string;
    waiting?: string;
    details(entry: EmojiGridEntry): {
      own: boolean;
      summary?: string;
      unavailable?: string;
    };
    choose(entry: EmojiGridEntry): void;
  };
}) {
  const text = labels[language];
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [composing, setComposing] = useState(false);
  const [selection, setSelection] = useState<CellKey | null>();
  const browsePosition = useRef<{
    position?: EmojiGridPosition;
    selection?: CellKey | null;
  }>(undefined);
  const pointer = useRef<{ x: number; y: number }>(undefined);
  const touch = useRef<{
    x: number;
    y: number;
    timer: ReturnType<typeof setTimeout>;
  }>(undefined);
  const held = useRef<string>(undefined);
  const [view, setView] = useState({ width: 0, height: 0, compact: false });
  const [top, setTop] = useState(0);
  const physicalTop = useRef(0);
  const previous = useRef<{
    layout: ReturnType<typeof emojiGridLayout>;
    term: string;
  }>(undefined);
  const results = useMemo(() => openEmojiPaletteResults(account), [account]);
  const server = useSyncExternalStore(results.subscribe, results.getSnapshot);
  const [local, setLocal] = useState<StandardCatalog | "failed" | undefined>(
    standardCatalog,
  );
  const history = composerEmojiHistory(account);
  const recent = useSyncExternalStore(history.subscribe, history.getSnapshot);
  const toneStore = composerEmojiTone(account);
  const confirmedTone = useSyncExternalStore(
    toneStore.subscribe,
    toneStore.getSnapshot,
  );
  const tone = confirmedTone ?? "default";
  const attempt = useSyncExternalStore(
    toneStore.subscribe,
    toneStore.getAttempt,
  );
  const [toneOpen, setToneOpen] = useState(false);
  const [toneSource] = useState(() => Symbol());
  const [restoreToneFocus, setRestoreToneFocus] = useState(true);
  const [toneFocus, setToneFocus] = useState<{ choice?: StandardEmojiTone }>();
  const [announcement, setAnnouncement] = useState<{
    text: string;
    count: number;
  }>();
  const mounted = useRef(false);
  const verifyTone = useRef<HTMLButtonElement>(null);
  const toneGroupId = `${id}-tones`;
  const toneDescriptionId = `${id}-tone-description`;
  const writingTone = toneIsSaving(attempt);
  const uncertainTone = toneNeedsVerification(attempt);
  const checkingTone = attempt?.kind === "checking";
  const toneText = emojiToneMessages[language];
  const visibleAttempt =
    toneOpen &&
    attempt &&
    (attempt.source === toneSource ||
      writingTone ||
      uncertainTone ||
      checkingTone)
      ? attempt.kind
      : null;
  const toneStatus =
    visibleAttempt && visibleAttempt !== "saving"
      ? toneText[visibleAttempt]
      : null;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (!toneOpen || !toneFocus) return;
    if (toneFocus.choice)
      document
        .getElementById(toneGroupId)
        ?.querySelector<HTMLButtonElement>(`[data-tone="${toneFocus.choice}"]`)
        ?.focus({ preventScroll: true });
    else verifyTone.current?.focus({ preventScroll: true });
  }, [toneFocus, toneGroupId, toneOpen]);

  function dismissTones(restore = true) {
    setToneFocus(undefined);
    setRestoreToneFocus(restore);
    setToneOpen(false);
  }

  function ownsToneFocus() {
    const active = document.activeElement;
    return (
      document.getElementById(toneGroupId)?.contains(active) ||
      (active != null && verifyTone.current === active)
    );
  }

  function announceTone(message: string) {
    setAnnouncement((previous) => ({
      text: message,
      count: (previous?.count ?? 0) + 1,
    }));
  }

  async function saveTone(value: StandardEmojiTone) {
    const result = await toneStore.choose(value, toneSource, online);
    if (!mounted.current || result === "ignored" || result === "cancelled")
      return;
    const group = document.getElementById(toneGroupId);
    if (result === "confirmed" || result === "same") {
      if (group) dismissTones(ownsToneFocus());
      if (result === "confirmed") announceTone(toneText.confirmed);
      return;
    }
    announceTone(toneText[result]);
    if (group && result === "unknown" && ownsToneFocus()) setToneFocus({});
  }

  async function checkTone() {
    const requested = attempt?.requested;
    const action = verifyTone.current;
    const focusedAction = action === document.activeElement;
    const result = await toneStore.verify(toneSource, online);
    if (!mounted.current || result === "ignored" || result === "cancelled")
      return;
    announceTone(toneText[result]);
    const restore =
      ownsToneFocus() ||
      (focusedAction &&
        action &&
        !action.isConnected &&
        document.activeElement === document.body);
    if (result === "confirmed") {
      if (document.getElementById(toneGroupId)) dismissTones(Boolean(restore));
    } else if ((result === "previous" || result === "different") && restore) {
      setToneFocus({ choice: requested });
    }
  }

  useEffect(() => {
    void results.refresh();
    void history.refresh();
    void toneStore.refresh();
    return results.close;
  }, [history, results, toneStore]);

  useEffect(() => {
    if (!term) results.clearSearch();
    else if (!composing) void results.search(term);
    return results.cancelSearch;
  }, [results, term, composing]);

  useEffect(() => {
    if (local) return;
    let live = true;
    void Promise.all([
      import("../mattermost/standard-emoji.ts"),
      import("../mattermost/standard-emoji-picker.ts"),
    ]).then(
      ([directory, picker]) => {
        standardCatalog ??= { ...directory, ...picker };
        if (live) setLocal(standardCatalog);
      },
      () => {
        if (live) setLocal("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [local]);

  useLayoutEffect(() => {
    const scroller = list.current;
    if (!scroller) return;
    const measure = () => {
      const width = scroller.clientWidth;
      const height = scroller.clientHeight;
      const compact = prefersActionSheet();
      setView((before) =>
        before.width === width &&
        before.height === height &&
        before.compact === compact
          ? before
          : { width, height, compact },
      );
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(scroller);
    window.addEventListener("resize", measure);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => () => clearTimeout(touch.current?.timer), []);

  const browsingEntries = server.browse.entries;
  const missingIds = server.browse.missing;
  useEffect(() => {
    if (server.browse.phase === "ready") {
      results.checkOmissions(
        recent.flatMap((entry) => (entry.kind === "custom" ? [entry.id] : [])),
      );
    }
  }, [results, recent, server.browse.phase]);
  const customEmpty =
    server.browse.phase === "ready" && !browsingEntries.length;
  const browseTail = server.browse.phase === "failed" || customEmpty;
  const searchEntries =
    !server.denied && server.search.term === term && !composing
      ? server.search.entries
      : emptyEntries;
  const groups = useMemo<readonly EmojiGridGroup[]>(() => {
    const history = recent.flatMap<EmojiGridEntry>((entry) => {
      if (entry.kind === "custom")
        return server.denied || missingIds?.has(entry.id) ? [] : [entry];
      const resolved =
        local && local !== "failed"
          ? local.findStandardEmoji(entry.name)
          : undefined;
      return resolved?.glyph
        ? [
            {
              ...entry,
              name: resolved.primaryName,
              glyph: resolved.glyph,
              aliases: [],
            },
          ]
        : [];
    });
    const standard =
      local && local !== "failed"
        ? local.standardEmojiCategories().map(({ id, emojis }) => ({
            id,
            title: text.groups[id],
            entries: emojis.map(({ primaryName, glyph }) => {
              const resolved =
                tone === "default"
                  ? undefined
                  : local.standardEmojiForTone(primaryName, tone);
              return {
                kind: "standard" as const,
                name: resolved?.primaryName ?? primaryName,
                catalogName: primaryName,
                glyph: resolved?.glyph ?? glyph,
                aliases: [],
              };
            }),
          }))
        : [];
    const historySection = {
      id: "recent",
      title: text.recent,
      entries: history,
      tail: history.length === 0,
    };
    const customSection = {
      id: "custom",
      title: text.custom,
      entries: browsingEntries,
      tail: browseTail,
    };
    if (!anchored) return [historySection, customSection, ...standard];
    // An empty or unavailable catalog should not push the first result offscreen.
    return [
      ...(history.length ? [historySection] : []),
      ...(browsingEntries.length ? [customSection] : []),
      ...standard,
      ...(!browsingEntries.length && !customEmpty ? [customSection] : []),
    ];
  }, [
    anchored,
    browseTail,
    browsingEntries,
    customEmpty,
    local,
    recent,
    missingIds,
    server.denied,
    text,
    tone,
  ]);

  const filtered = useMemo<readonly EmojiGridGroup[]>(() => {
    if (!term) return [];
    const standard = new Map<string, EmojiGridEntry>();
    if (local && local !== "failed") {
      for (const { primaryName, aliases, glyph } of local.searchStandardEmoji(
        term,
      )) {
        const resolved =
          tone === "default"
            ? undefined
            : local.standardEmojiForTone(primaryName, tone);
        const name = resolved?.primaryName ?? primaryName;
        if (!standard.has(name))
          standard.set(name, {
            kind: "standard",
            name,
            catalogName: primaryName,
            glyph: resolved?.glyph ?? glyph,
            aliases,
          });
      }
    }
    const custom = new Map<string, EmojiGridEntry>(
      searchEntries
        .filter((entry) => !missingIds?.has(entry.id))
        .map((entry) => [entry.name, entry]),
    );
    for (const entry of server.denied ? [] : (reaction?.searchable ?? []))
      if (
        !missingIds?.has(entry.id) &&
        entry.name.includes(term) &&
        !custom.has(entry.name)
      )
        custom.set(entry.name, entry);
    return [
      {
        id: "results",
        title: text.results,
        entries: [...standard.values(), ...custom.values()],
      },
    ];
  }, [
    local,
    reaction?.searchable,
    missingIds,
    searchEntries,
    server.denied,
    term,
    text,
    tone,
  ]);

  const cellSize = view.compact ? 44 : 36;
  const columns = term ? 1 : Math.max(1, Math.floor(view.width / cellSize));
  const rowSize = term ? 48 : cellSize;
  const layout = useMemo(
    () =>
      emojiGridLayout(
        term ? filtered : groups,
        columns,
        rowSize,
        term ? 0 : view.height,
      ),
    [columns, filtered, groups, rowSize, term, view.height],
  );

  useLayoutEffect(() => {
    const scroller = list.current;
    if (!scroller) return;
    const prior = previous.current;
    previous.current = { layout, term };
    let next = physicalTop.current;
    if (prior && prior.term !== term) {
      next = term
        ? 0
        : emojiScrollTop(layout, browsePosition.current?.position);
    } else if (prior && prior.layout !== layout && (!anchored || next > 0)) {
      let anchor = emojiPosition(prior.layout, next);
      // If the pointer still rests on a selected tile, keep its row under it.
      if (
        selection &&
        pointer.current &&
        emojiFindCell(prior.layout, selection.group, selection.key) &&
        emojiFindCell(layout, selection.group, selection.key)
      ) {
        const row = emojiScrollTop(prior.layout, { ...selection, offset: 0 });
        const y = pointer.current.y - scroller.getBoundingClientRect().top;
        if (y >= row - next && y < row - next + prior.layout.rowHeight)
          anchor = { ...selection, offset: next - row };
      }
      next = emojiScrollTop(layout, anchor);
    }
    scroller.scrollTop = next;
    physicalTop.current = scroller.scrollTop;
    setTop(scroller.scrollTop);
  }, [anchored, layout, selection, term]);

  useEffect(() => {
    const section = layout.sections.find((group) => group.id === "custom");
    if (!section) return;
    const ids = emojiWindow(layout, section, top, view.height).flatMap((row) =>
      section.entries
        .slice(row * columns, (row + 1) * columns)
        .flatMap((entry) => (entry.kind === "custom" ? [entry.id] : [])),
    );
    results.prioritize(ids);
  }, [layout, columns, results, top, view.height]);

  const custom = term
    ? server.search.term === term && !composing
      ? server.search
      : undefined
    : server.browse;
  const waiting =
    !server.denied &&
    (!term || !composing) &&
    (!custom || custom.phase === "idle" || custom.phase === "loading");
  const failed = custom?.phase === "failed";
  const active = emojiGroupAt(layout, top)?.id;
  const selected =
    selection === null
      ? undefined
      : ((selection && emojiFindCell(layout, selection.group, selection.key)) ??
        emojiCell(
          layout.sections.find((item) => item.entries.length > 0),
          0,
        ));
  const selectedReaction = selected && reaction?.details(selected.entry);

  function optionId(cell: EmojiCell) {
    return `${id}-${cell.section.id}-${emojiKey(cell.entry)}`;
  }

  function choose({ entry }: EmojiCell) {
    if (reaction) {
      if (!reaction.busy && !reaction.details(entry).unavailable)
        reaction.choose(entry);
      return;
    }
    const choice: EmojiInsertion =
      entry.kind === "standard"
        ? {
            text: entry.glyph,
            reference: { kind: "standard", name: entry.name },
          }
        : {
            text: `:${entry.name}:`,
            reference: { kind: "custom", id: entry.id, name: entry.name },
          };
    if (close(choice)) history.remember(choice.reference);
  }

  function select(cell?: EmojiCell) {
    setSelection(
      cell ? { group: cell.section.id, key: emojiKey(cell.entry) } : null,
    );
  }

  function endHold() {
    clearTimeout(touch.current?.timer);
    touch.current = undefined;
  }

  function updateTop(next: number) {
    if (next !== physicalTop.current) endHold();
    physicalTop.current = next;
    setTop(next);
  }

  function scrollTo(next: number) {
    const scroller = list.current;
    if (!scroller) return;
    scroller.scrollTop = next;
    updateTop(scroller.scrollTop);
  }

  function reveal(cell: EmojiCell, jump = false) {
    const section = cell.section;
    const row = section.gridStart + Math.floor(cell.index / columns) * rowSize;
    const header = section.gridStart - section.start;
    const origin = jump ? section.start : physicalTop.current;
    const next =
      row < origin + header
        ? row - header
        : Math.max(origin, row + rowSize - view.height);
    scrollTo(next);
  }

  function go(group: string) {
    const section = layout.sections.find(({ id }) => id === group);
    if (!section) return;
    scrollTo(section.start);
    select(emojiCell(section, 0));
  }

  function move(event: KeyboardEvent<HTMLElement>, inSearch: boolean) {
    if (
      composing ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    if (event.key === "Enter" || (!inSearch && event.key === " ")) {
      event.preventDefault();
      if (selected) choose(selected);
      return;
    }
    const startsAt = layout.sections.findIndex(({ id }) => id === active);
    const cursor =
      selected ??
      emojiCell(
        layout.sections
          .slice(startsAt)
          .find((section) => section.entries.length) ??
          layout.sections.find((section) => section.entries.length),
        0,
      );
    if (!cursor) return;
    if (inSearch && event.key === "ArrowDown") {
      event.preventDefault();
      grid.current?.focus({ preventScroll: true });
      select(cursor);
      reveal(cursor);
      return;
    }
    if (inSearch && (term || !["ArrowLeft", "ArrowRight"].includes(event.key)))
      return;
    const next = selected
      ? emojiMove(layout, selected, event.key, view.height)
      : navigationKeys.has(event.key)
        ? cursor
        : undefined;
    if (!next) return;
    event.preventDefault();
    select(next);
    reveal(next, !term && next.section.id !== selected?.section.id);
  }

  function searchFor(value: string, commit = !composing) {
    setQuery(value);
    if (!commit) return;
    const next = value.trim().replaceAll(":", "").toLowerCase();
    if (next === term) return;
    if (!term)
      browsePosition.current = {
        position: emojiPosition(
          layout,
          list.current?.scrollTop ?? physicalTop.current,
        ),
        selection,
      };
    setSelection(next ? undefined : browsePosition.current?.selection);
    setTerm(next);
  }

  function renderCell(
    section: (typeof layout.sections)[number],
    index: number,
  ) {
    const cell = emojiCell(section, index);
    if (!cell) return null;
    const { entry } = cell;
    const key = optionId(cell);
    const details = reaction?.details(entry);
    const unavailable = details?.unavailable;
    return (
      // biome-ignore lint/a11y/useSemanticElements: A virtualized gridcell activates this actual button.
      <button
        type="button"
        id={key}
        key={emojiKey(entry)}
        role="gridcell"
        tabIndex={-1}
        aria-label={entry.name}
        aria-description={unavailable ?? details?.summary}
        aria-disabled={Boolean(reaction?.busy || unavailable) || undefined}
        aria-busy={
          (reaction?.busy &&
            selected?.section === section &&
            selected.index === index) ||
          undefined
        }
        data-tooltip={unavailable}
        aria-colindex={(index % columns) + 1}
        aria-selected={
          selected?.section === section && selected.index === index
        }
        data-name={entry.name}
        data-own={details?.own || undefined}
        data-unavailable={Boolean(unavailable) || undefined}
        onPointerDown={(event) => {
          endHold();
          held.current = undefined;
          if (event.pointerType === "mouse") event.preventDefault();
          else if (event.pointerType === "touch" && event.isPrimary) {
            const { clientX, clientY } = event;
            touch.current = {
              x: clientX,
              y: clientY,
              timer: setTimeout(() => {
                held.current = key;
                select(cell);
              }, 350),
            };
          }
        }}
        onPointerMove={({ clientX, clientY, pointerType }) => {
          if (pointerType === "touch") {
            const press = touch.current;
            if (press && Math.hypot(clientX - press.x, clientY - press.y) > 8)
              endHold();
            return;
          }
          if (pointer.current?.x === clientX && pointer.current.y === clientY)
            return;
          pointer.current = { x: clientX, y: clientY };
          select(cell);
        }}
        onPointerUp={endHold}
        onPointerCancel={endHold}
        onContextMenu={(event) => event.preventDefault()}
        onClick={() => {
          const previewed = held.current === key;
          held.current = undefined;
          if (!previewed) choose(cell);
        }}
      >
        <span className="composer-emoji-face" aria-hidden="true">
          <EmojiFace entry={entry} account={account} tile />
        </span>
        {term && (
          <span className="composer-emoji-names" aria-hidden="true">
            <strong>:{entry.name}:</strong>{" "}
            {entry.kind === "standard" && entry.aliases.length > 0 && (
              <small>
                {entry.aliases.map((alias) => `:${alias}:`).join(" ")}
              </small>
            )}
          </span>
        )}
        {term && details?.summary && (
          <small className="composer-emoji-reaction-meta" aria-hidden="true">
            {details.summary}
          </small>
        )}
      </button>
    );
  }
  const Palette = anchored ? AnchoredEmojiPalette : EmojiPaletteDialog;
  return (
    <Palette
      anchor={anchor}
      keyboard={keyboard}
      title={reaction?.title ?? title ?? text.title}
      search={search}
      composing={composing}
      close={close}
      cancel={toneOpen ? () => dismissTones() : undefined}
      closeLabel={toneOpen ? undefined : text.close}
      header={
        <>
          <div className="composer-emoji-search" hidden={toneOpen}>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            >
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
            <input
              ref={search}
              role="combobox"
              aria-label={text.search}
              aria-autocomplete="list"
              aria-controls={`${id}-options`}
              aria-describedby={
                reaction?.limit ? `${id}-reaction-limit` : undefined
              }
              aria-expanded="true"
              aria-activedescendant={selected && optionId(selected)}
              aria-haspopup="grid"
              autoComplete="off"
              spellCheck={false}
              placeholder={text.search}
              value={query}
              onChange={(event) => searchFor(event.currentTarget.value)}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={(event) => {
                setComposing(false);
                searchFor(event.currentTarget.value, true);
              }}
              onKeyDown={(event) => move(event, true)}
            />
            {query && (
              <button
                type="button"
                aria-label={text.clear}
                data-tooltip={text.clear}
                onClick={() => {
                  searchFor("", true);
                  search.current?.focus({ preventScroll: true });
                }}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                >
                  <path d="m6 6 12 12m0-12-12 12" />
                </svg>
              </button>
            )}
          </div>
          <EmojiToneControls
            id={toneGroupId}
            language={language}
            tone={confirmedTone}
            requested={writingTone ? attempt?.requested : undefined}
            blocked={writingTone || uncertainTone || checkingTone}
            description={uncertainTone ? toneDescriptionId : undefined}
            restoreFocus={restoreToneFocus}
            expanded={toneOpen}
            open={() => {
              if (composing) return;
              setToneOpen(true);
              if (uncertainTone) setToneFocus({});
            }}
            dismiss={() => dismissTones()}
            choose={(value) => void saveTone(value)}
          />
        </>
      }
    >
      {reaction?.limit && (
        <div
          className="composer-emoji-reaction-limit"
          id={`${id}-reaction-limit`}
          role="note"
        >
          <svg
            aria-hidden="true"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v4m0 4h.01" />
          </svg>
          <p>
            <strong>{reaction.limit.title}</strong> {reaction.limit.detail}
          </p>
        </div>
      )}
      {!term && (
        <EmojiCategoryNav
          groups={groups}
          active={active}
          label={text.categories}
          gridId={id}
          go={go}
        />
      )}
      <div
        className="composer-emoji-scroll"
        ref={list}
        onScroll={(event) => updateTop(event.currentTarget.scrollTop)}
        onPointerLeave={() => {
          pointer.current = undefined;
        }}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: The continuous windowed grid uses positioned rows. */}
        <div
          id={`${id}-options`}
          ref={grid}
          role="grid"
          tabIndex={layout.rowCount ? 0 : -1}
          aria-label={
            term ? text.results : (reaction?.title ?? title ?? text.title)
          }
          aria-rowcount={layout.rowCount}
          aria-colcount={columns}
          aria-activedescendant={selected && optionId(selected)}
          aria-busy={Boolean(term && waiting) || undefined}
          onKeyDown={(event) => {
            if (event.target === grid.current) move(event, false);
          }}
        >
          {layout.sections.map((section) => (
            // biome-ignore lint/a11y/useSemanticElements: Each portion groups its windowed rows.
            <div
              key={section.id}
              id={`${id}-group-${section.id}`}
              className="composer-emoji-group"
              role="rowgroup"
              aria-label={section.title}
              aria-busy={section.id === "custom" && waiting ? true : undefined}
              data-category={section.id}
            >
              <div className="composer-emoji-group__title" aria-hidden="true">
                {section.title}
              </div>
              <div
                className="composer-emoji-rows"
                style={{ blockSize: section.rows * rowSize }}
              >
                {emojiWindow(layout, section, top, view.height, selected).map(
                  (row) => (
                    // biome-ignore lint/a11y/useSemanticElements: Grid rows are positioned inside the scrolling window.
                    <div
                      key={row}
                      role="row"
                      tabIndex={-1}
                      aria-rowindex={section.firstRow + row + 1}
                      className="composer-emoji-row"
                      data-search={Boolean(term) || undefined}
                      style={{
                        insetBlockStart: row * rowSize,
                        blockSize: rowSize,
                        gridTemplateColumns: term
                          ? "minmax(0, 1fr)"
                          : `repeat(${columns}, ${cellSize}px)`,
                      }}
                    >
                      {Array.from(
                        {
                          length: Math.min(
                            columns,
                            section.entries.length - row * columns,
                          ),
                        },
                        (_, column) =>
                          renderCell(section, row * columns + column),
                      )}
                    </div>
                  ),
                )}
              </div>
              {section.tail && (
                <div className="composer-emoji-pagination">
                  {section.id === "recent" ? (
                    <p className="composer-emoji-state">{text.recentEmpty}</p>
                  ) : failed ? (
                    <>
                      <p className="composer-emoji-state" role="status">
                        {text.problem}
                      </p>
                      <button
                        type="button"
                        className="composer-emoji-more"
                        onClick={() => {
                          search.current?.focus({ preventScroll: true });
                          void results.retry();
                        }}
                      >
                        {text.retry}
                      </button>
                    </>
                  ) : (
                    <p className="composer-emoji-state">{text.customEmpty}</p>
                  )}
                </div>
              )}
            </div>
          ))}
          {layout.endSpace > 0 && (
            <div aria-hidden="true" style={{ blockSize: layout.endSpace }} />
          )}
        </div>
        {term &&
          !layout.rowCount &&
          !composing &&
          !waiting &&
          local &&
          local !== "failed" &&
          !failed && (
            <div className="composer-emoji-empty" role="status">
              <strong>{text.noResults}</strong>
              <p>{text.noResultsHelp}</p>
            </div>
          )}
        {local === "failed" && (
          <p className="composer-emoji-state" role="status">
            {text.localProblem}
          </p>
        )}
        {term && failed && (
          <div className="composer-emoji-pagination">
            <p className="composer-emoji-state" role="status">
              {text.problem}
            </p>
            <button
              type="button"
              className="composer-emoji-more"
              onClick={() => {
                search.current?.focus({ preventScroll: true });
                void results.search(term);
              }}
            >
              {text.retry}
            </button>
          </div>
        )}
      </div>
      <div
        aria-hidden={toneStatus == null && !reaction}
        data-tone-choice={toneOpen || undefined}
        className="composer-emoji-preview"
      >
        {toneStatus ? (
          <>
            <p
              className="composer-emoji-tone-status"
              data-error={
                [
                  "forbidden",
                  "refused",
                  "unauthorized",
                  "offline",
                  "unknown",
                  "unreachable",
                ].includes(visibleAttempt ?? "") || undefined
              }
            >
              {toneStatus}
            </p>
            {(uncertainTone || checkingTone) && (
              <button
                type="button"
                className="composer-emoji-more composer-emoji-tone-check"
                ref={verifyTone}
                aria-disabled={checkingTone || undefined}
                aria-busy={checkingTone || undefined}
                onClick={(event) => {
                  if (checkingTone) return;
                  event.currentTarget.focus({ preventScroll: true });
                  void checkTone();
                }}
              >
                {toneText.verify}
              </button>
            )}
          </>
        ) : (
          selected && (
            <>
              <span className="composer-emoji-face">
                <EmojiFace
                  key={emojiKey(selected.entry)}
                  entry={selected.entry}
                  account={account}
                />
              </span>
              <div>
                <strong
                  data-tooltip={selected.entry.name}
                  data-tooltip-overflow=""
                >
                  :{selected.entry.name}:
                </strong>
                <small>
                  {selectedReaction?.unavailable ??
                    selectedReaction?.summary ??
                    (selected.entry.kind === "standard" &&
                    selected.entry.aliases.length
                      ? selected.entry.aliases
                          .map((alias) => `:${alias}:`)
                          .join(" ")
                      : selected.entry.kind === "custom"
                        ? text.custom
                        : selected.section.id === "recent" ||
                            selected.section.id === "results"
                          ? text.standard
                          : selected.section.title)}
                </small>
                {(reaction?.waiting || reaction?.issue) && (
                  <small
                    className="composer-emoji-reaction-receipt"
                    data-error={Boolean(reaction.issue) || undefined}
                    role="status"
                  >
                    {reaction.waiting ?? reaction.issue}
                  </small>
                )}
              </div>
            </>
          )
        )}
      </div>
      <span id={toneDescriptionId} className="composer-emoji-tone-sr">
        {uncertainTone ? toneText.unknown : ""}
      </span>
      <span role="status" className="composer-emoji-tone-sr">
        {announcement && (
          <span key={announcement.count}>{announcement.text}</span>
        )}
      </span>
    </Palette>
  );
}
