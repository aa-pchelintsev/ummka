import {
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { ThreadMark } from "./ChannelsFrame.tsx";
import {
  type CollectionReadingPlace,
  CollectionScroll,
  collectionReadingPlace,
  restoreCollectionReadingPlace,
} from "./CollectionScroll.tsx";
import { composerAttachments } from "./composer-attachments.ts";
import { draftFileSize } from "./composer-file-copy.ts";
import {
  useAccountHourCycle,
  useAccountTimeZone,
} from "./display-preferences.ts";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import type { useWorkingDraftList } from "./use-working-draft-list.ts";
import type {
  WorkingDraftRow,
  WorkingDraftSelection,
} from "./working-draft-selection.ts";
import "./working-drafts-pane.css";

const filePlural = new Intl.PluralRules("ru");
function russianFiles(count: number) {
  const form = filePlural.select(count);
  return `${count} ${form === "one" ? "файл" : form === "few" ? "файла" : "файлов"}`;
}

const copy = {
  en: {
    title: "Drafts",
    back: "Back to drafts",
    caption: "Messages and replies",
    loading: "Loading drafts…",
    empty: "No drafts",
    offline: "Offline. Showing the last saved drafts.",
    disabled: "Draft syncing is off. Drafts stay on this device.",
    denied: "You no longer have access to this team’s drafts.",
    failed: "Couldn’t read drafts.",
    retry: "Retry",
    thread: "Thread reply",
    choices: "Two draft versions",
    decide: "Two versions. Choose which one to continue.",
    here: "On this device",
    remote: "From another device",
    keep: "Continue from this device",
    take: "Take from another device",
    checking: "Checking both versions…",
    changed: "The draft changed. Check the latest versions.",
    same: "The versions now match.",
    missing: "The other version was removed.",
    unavailable: "This draft is unavailable.",
    unsupported: "This app can’t continue the other version.",
    fileLimit: (count: number, limit: number) =>
      `Both versions contain ${count} files. The limit is ${limit}. Both versions are kept.`,
    commandPending:
      "Wait for the command to finish before replacing this draft.",
    showText: "Show full text",
    hideText: "Show less",
    missingFiles: (count: number) =>
      count === 1
        ? "1 more file: details not loaded"
        : `${count} more files: details not loaded`,
    files: (count: number) => (count === 1 ? "1 file" : `${count} files`),
    keepText: "Keep this text",
    keepFiles: (files: string) => `Keep this text and ${files}`,
    takeFiles: (count: number) =>
      `Text from another device, files from both versions: ${count}`,
  },
  ru: {
    title: "Черновики",
    back: "Назад к черновикам",
    caption: "Сообщения и ответы",
    loading: "Загружаем черновики…",
    empty: "Черновиков пока нет",
    offline: "Нет связи. Показано последнее загруженное",
    disabled: "Синхронизация выключена. Черновики хранятся на этом устройстве",
    denied: "У вас больше нет доступа к черновикам этой команды",
    failed: "Не удалось прочитать черновики",
    retry: "Повторить",
    thread: "Ответ в треде",
    choices: "Две версии черновика",
    decide: "Две версии — выберите, какую продолжить",
    here: "На этом устройстве",
    remote: "С другого устройства",
    keep: "Продолжить с этого устройства",
    take: "Взять с другого устройства",
    checking: "Загружаем…",
    changed: "Черновик изменился. Проверьте актуальные версии",
    same: "Версии совпали",
    missing: "Версию с другого устройства удалили",
    unavailable: "Черновик недоступен",
    unsupported:
      "Эта версия содержит элементы, которые редактор не поддерживает",
    fileLimit: (count: number, limit: number) =>
      `Вместе получится ${russianFiles(count)}, больше допустимых ${limit}. Обе версии сохранены.`,
    commandPending: "Дождитесь завершения команды перед заменой черновика",
    showText: "Показать полностью",
    hideText: "Свернуть текст",
    missingFiles: (count: number) =>
      `Ещё ${russianFiles(count)}: сведения не загружены`,
    files: russianFiles,
    keepText: "Останется этот текст",
    keepFiles: (files: string) => `Останутся этот текст и ${files}`,
    takeFiles: (count: number) =>
      `Текст с другого устройства, файлы обеих версий: ${count}`,
  },
};

export const workingDraftPaneCopy = copy;
type Offered = Extract<WorkingDraftSelection, { kind: "choice" | "changed" }>;
type Prepared = Extract<WorkingDraftSelection, { kind: "ready" }>;
type Source = ReturnType<typeof useWorkingDraftList>;
type Attempt = { key: string; controller: AbortController };
type Choice = {
  attempt: Attempt;
  pending: boolean;
  offered?: Offered;
  notice?: string;
};
type FileLabel = {
  id: string;
  name?: string | null;
  size?: number | string | null;
};

function draftKey(row: WorkingDraftRow) {
  return JSON.stringify([row.channelId, row.rootId]);
}

export function WorkingDraftMark() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M15.5 5.5l3 3M9 15l.6-3.6 8.7-8.7a2.1 2.1 0 0 1 3 3l-8.7 8.7L9 15Z" />
    </svg>
  );
}

function Version({
  title,
  message,
  files,
  language,
  label,
  summary,
  blocked,
  pending,
  choose,
}: {
  title: string;
  message: string;
  files: FileLabel[];
  language: EntryLanguage;
  label: string;
  summary?: string;
  blocked?: string;
  pending: boolean;
  choose(): void;
}) {
  const text = copy[language];
  const description = useId();
  const preview = useRef<HTMLParagraphElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const node = preview.current;
    if (!node || expanded || !message.trim()) return;
    const measure = () =>
      setOverflows(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded, message]);
  const missing = files.filter(({ name }) => !name).length;
  return (
    <div className="working-draft-version">
      <h3>{title}</h3>
      {message.trim() && (
        <p
          className="working-draft-preview"
          data-expanded={expanded || undefined}
          ref={preview}
        >
          {message}
        </p>
      )}
      {overflows && (
        <button
          type="button"
          className="working-draft-action"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? text.hideText : text.showText}
        </button>
      )}
      {files.length > 0 && (
        <ul className="working-draft-file-list">
          {files
            .filter(({ name }) => name)
            .map(({ id, name, size }) => (
              <li key={id}>
                {name}
                {size != null && ` · ${draftFileSize(String(size), language)}`}
              </li>
            ))}
          {missing > 0 && <li>{text.missingFiles(missing)}</li>}
        </ul>
      )}
      <button
        type="button"
        className="working-draft-action"
        aria-disabled={blocked || pending ? true : undefined}
        aria-describedby={blocked || summary ? description : undefined}
        onClick={() => {
          if (!blocked && !pending) choose();
        }}
      >
        {label}
      </button>
      {(blocked || summary) && (
        <p id={description} className="working-draft-meta">
          {blocked ?? summary}
        </p>
      )}
    </div>
  );
}

function VersionChoices({
  choice,
  language,
  time,
  editedAt,
  id,
  choose,
}: {
  choice: Choice;
  language: EntryLanguage;
  time: (value: number) => string;
  editedAt: number | null;
  id: string;
  choose(source: "local" | "server"): void;
}) {
  const text = copy[language];
  const snapshot = choice.offered?.detail;
  const localDraft = snapshot?.draft?.local;
  const remoteDraft = snapshot?.draft?.serverDraft;
  const local = composerAttachments(
    localDraft?.adopted?.files ?? [],
    snapshot?.files ?? [],
  );
  const remote =
    remoteDraft?.fileIds.map((id) => {
      const info = remoteDraft.metadata?.files?.find(
        (entry) => entry.id === id,
      );
      return { id, name: info?.name, size: info?.size };
    }) ?? [];
  const localFiles = local.map((entry) =>
    "document" in entry ? { id: entry.id, ...entry.document } : entry,
  );
  const adoption = snapshot?.draft?.serverAdoption;
  const blocked =
    adoption?.kind === "ready"
      ? undefined
      : adoption?.kind === "fileLimit"
        ? text.fileLimit(adoption.fileCount, adoption.limit)
        : adoption
          ? text[adoption.kind]
          : text.unavailable;
  return (
    <fieldset
      id={id}
      className="working-draft-options"
      aria-labelledby={`${id}-title`}
      aria-busy={choice.pending || undefined}
    >
      <h2 id={`${id}-title`}>{text.choices}</h2>
      {(choice.pending || choice.notice) && (
        <div className="working-draft-meta" role="status">
          {choice.pending ? text.checking : choice.notice}
        </div>
      )}
      {snapshot?.draft?.origin === "local" && localDraft && (
        <Version
          title={editedAt ? `${text.here} · ${time(editedAt)}` : text.here}
          message={localDraft.message}
          files={localFiles}
          language={language}
          label={text.keep}
          summary={
            local.length
              ? text.keepFiles(text.files(local.length))
              : text.keepText
          }
          pending={choice.pending}
          choose={() => choose("local")}
        />
      )}
      {remoteDraft && (
        <Version
          title={`${text.remote} · ${time(remoteDraft.updateAt)}`}
          message={remoteDraft.message}
          files={remote}
          language={language}
          label={text.take}
          summary={
            adoption?.kind === "ready"
              ? text.takeFiles(adoption.fileCount)
              : undefined
          }
          blocked={blocked}
          pending={choice.pending}
          choose={() => choose("server")}
        />
      )}
    </fieldset>
  );
}

export function WorkingDraftsPane({
  source,
  language,
  reading,
  viewport,
  cancelChoice,
  onNavigate,
  currentChannelId,
  posts,
  channelTitle,
  open,
}: {
  source: Source;
  language: EntryLanguage;
  reading: CollectionReadingPlace | undefined;
  viewport: RefObject<HTMLDivElement | null>;
  cancelChoice: RefObject<((mode?: "pending") => boolean) | null>;
  onNavigate(): void;
  currentChannelId: string | null;
  posts: readonly { id: string; message: string }[] | undefined;
  channelTitle(id: string): string | undefined;
  open(target: Prepared, place: CollectionReadingPlace): Promise<boolean>;
}) {
  const text = copy[language];
  const hourCycle = useAccountHourCycle();
  const time = new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle,
    timeZone: useAccountTimeZone(),
  }).format;
  const basis = useId();
  const running = useRef<Attempt | null>(null);
  const opening = useRef(reading);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [note, setNote] = useState<{ key: string; text: string } | null>(null);
  const rows = source.state.value?.drafts;
  const roots = useMemo(() => {
    if (
      !posts ||
      !rows?.some((row) => row.rootId && row.channelId === currentChannelId)
    )
      return;
    return new Map(posts.map(({ id, message }) => [id, message]));
  }, [currentChannelId, posts, rows]);
  function rowTitle(row: WorkingDraftRow) {
    if (row.rootId && row.channelId === currentChannelId) {
      const heading = roots
        ?.get(row.rootId)
        ?.split("\n")
        .find((line) => line.trim())
        ?.trim();
      if (heading) return heading;
    }
    const title = channelTitle(row.channelId);
    if (title === undefined) return row.rootId ? text.thread : text.title;
    return row.rootId ? `${text.thread} · ${title}` : title;
  }
  useLayoutEffect(() => {
    if (!rows || !opening.current) return;
    restoreCollectionReadingPlace(viewport.current, opening.current);
    opening.current = undefined;
  }, [rows, viewport]);
  useLayoutEffect(() => () => running.current?.controller.abort(), []);
  useLayoutEffect(() => {
    if (source.state.status === "forbidden") {
      running.current?.controller.abort();
      running.current = null;
      setChoice(null);
      setNote(null);
    }
  }, [source.state.status]);

  function collapse(focus: boolean) {
    const attempt = running.current;
    if (!attempt) return false;
    attempt.controller.abort();
    running.current = null;
    setChoice(null);
    if (focus)
      viewport.current
        ?.querySelector<HTMLButtonElement>(
          `[data-collection-post="${CSS.escape(attempt.key)}"]`,
        )
        ?.focus({ preventScroll: true });
    return true;
  }
  useLayoutEffect(() => {
    cancelChoice.current = (mode) => {
      if (mode === "pending" && !choice?.pending) return false;
      return collapse(mode !== "pending");
    };
    return () => {
      cancelChoice.current = null;
    };
  });

  async function show(result: WorkingDraftSelection, attempt: Attempt) {
    if (running.current !== attempt || attempt.controller.signal.aborted)
      return;
    if (result.kind === "ready" && viewport.current) {
      const place = collectionReadingPlace(viewport.current);
      const moved = await open(result, { ...place, focusedId: attempt.key });
      if (moved || running.current !== attempt) return;
    }
    if (result.kind === "choice" || result.kind === "changed") {
      if (result.kind === "changed" && !result.detail.draft?.serverDraft) {
        setNote({
          key: attempt.key,
          text:
            result.detail.draft?.serverComparison === "same"
              ? text.same
              : result.detail.draft?.serverComparison === "missing"
                ? text.missing
                : text.changed,
        });
        collapse(true);
      } else {
        setChoice({
          attempt,
          pending: false,
          offered: result,
          notice: result.kind === "changed" ? text.changed : undefined,
        });
      }
      return;
    }
    if (result.kind !== "cancelled")
      setNote({
        key: attempt.key,
        text:
          result.kind === "missing"
            ? text.missing
            : result.kind === "failed"
              ? text.failed
              : text.unavailable,
      });
    collapse(true);
  }

  function start(row: WorkingDraftRow) {
    const key = draftKey(row);
    if (running.current?.key === key) {
      collapse(true);
      return;
    }
    onNavigate();
    collapse(false);
    setNote(null);
    const attempt = { key, controller: new AbortController() };
    running.current = attempt;
    setChoice({ attempt, pending: true });
    void source
      .prepareSelection(row, attempt.controller.signal)
      .then((result) => show(result, attempt));
  }
  function select(which: "local" | "server") {
    if (!choice?.offered || choice.pending) return;
    onNavigate();
    setChoice({ ...choice, pending: true });
    const { attempt, offered } = choice;
    void offered.select(which).then((result) => show(result, attempt));
  }

  const status = source.state.status;
  return (
    <div className="working-drafts-viewport">
      <CollectionScroll pane={viewport} label={text.title}>
        <div className="working-drafts-list panel-column">
          {status === "loading" && (
            <PanelState
              variant="pending"
              message={text.loading}
              role="status"
            />
          )}
          {status === "forbidden" && (
            <PanelState variant="error" title={text.denied} role="alert" />
          )}
          {status === "offline" && (
            <PanelState
              variant="offline"
              message={text.offline}
              role="status"
            />
          )}
          {status === "failed" && (
            <PanelState
              variant={rows ? "stale" : "error"}
              message={text.failed}
              action={
                <PanelRetry data-collection-retry onClick={source.reopen}>
                  {text.retry}
                </PanelRetry>
              }
            />
          )}
          {status !== "offline" &&
            source.state.value?.server.kind === "disabled" && (
              <PanelState
                variant="stale"
                message={text.disabled}
                role="status"
              />
            )}
          {rows?.length === 0 && status !== "loading" && (
            <PanelState variant="empty" title={text.empty} />
          )}
          {rows?.map((row, index) => {
            const key = draftKey(row);
            const active = choice?.attempt.key === key ? choice : undefined;
            const displaysConflict =
              row.origin === "local" && !!row.serverAlternative;
            const selected =
              row.origin === "empty" ? row.serverAlternative : row;
            const options = `${basis}-draft-${index}`;
            return (
              <div key={key} className="working-draft-row">
                <button
                  type="button"
                  className="working-draft-row-button"
                  data-collection-post={key}
                  aria-expanded={
                    displaysConflict || active?.offered ? !!active : undefined
                  }
                  aria-controls={active ? options : undefined}
                  onClick={() => start(row)}
                >
                  {row.rootId ? <ThreadMark /> : <WorkingDraftMark />}
                  <span>
                    <strong>{rowTitle(row)}</strong>
                    {selected?.message.trim() && (
                      <span className="working-draft-row-preview">
                        {selected.message}
                      </span>
                    )}
                    {displaysConflict ? (
                      <span className="working-draft-meta">{text.decide}</span>
                    ) : (
                      <span className="working-draft-meta">
                        {[
                          row.origin !== "local" && text.remote,
                          selected?.fileCount && text.files(selected.fileCount),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                  </span>
                </button>
                {active && (displaysConflict || active.offered) && (
                  <VersionChoices
                    choice={active}
                    id={options}
                    language={language}
                    time={time}
                    editedAt={
                      active.offered?.kind === "changed" ? null : row.editedAt
                    }
                    choose={select}
                  />
                )}
                {active?.pending && !displaysConflict && !active.offered && (
                  <p className="working-draft-meta" role="status">
                    {text.checking}
                  </p>
                )}
                {note?.key === key && (
                  <p className="working-draft-meta" role="status">
                    {note.text}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </CollectionScroll>
    </div>
  );
}
