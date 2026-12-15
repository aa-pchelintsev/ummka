import type { ReactNode, RefObject } from "react";
import { isDesktop } from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type { ComposerFormat } from "./composer-format.ts";
import { formattingNeedsRead } from "./composer-formatting-preferences.ts";
import { DraftFileIcon } from "./DraftAttachmentList.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { PublishedPostLink } from "./PublishedPostLink.tsx";
import { publishedLinkTarget } from "./published-link-target.ts";
import type { useComposerTools } from "./use-composer-tools.ts";
import "./composer-tools.css";

const copy = {
  en: {
    format: "Formatting",
    formattingUnknown: "The formatting preference has not been loaded yet",
    formattingShown: "Formatting bar shown",
    formattingHidden: "Formatting bar hidden",
    checkFormatting: "Check",
    formattingStatus: {
      saving: "",
      slow: "Saving the formatting bar preference…",
      busy: "The formatting bar is being changed in another app window",
      offline: "The formatting preference cannot be changed offline",
      forbidden:
        "Couldn't save: you don't have permission to change this preference",
      refused: "The server declined the change to the formatting bar",
      unauthorized: "Couldn't save: sign in again",
      unknown: "Couldn't confirm whether the formatting preference was saved",
      checking: "Checking the formatting bar preference…",
      unreachable: "Couldn't check: no connection",
      previous: "The formatting bar preference is unchanged",
    },
    emoji: "Insert emoji",
    preview: "Preview",
    edit: "Back to text",
    region: "Message preview",
    linkLabel: "Link text",
    help: "Markdown help",
    files: "Attachments",
    heading: "Heading",
    bold: "Bold",
    italic: "Italic",
    strike: "Strikethrough",
    code: "Inline code",
    codeBlock: "Code block",
    quote: "Quote",
    list: "Bulleted list",
    ordered: "Numbered list",
    link: "Insert link",
  },
  ru: {
    format: "Форматирование",
    formattingUnknown: "Настройка панели ещё не прочитана",
    formattingShown: "Панель форматирования показана",
    formattingHidden: "Панель форматирования скрыта",
    checkFormatting: "Проверить",
    formattingStatus: {
      saving: "",
      slow: "Сохраняем вид панели…",
      busy: "Панель меняют в другом окне приложения",
      offline: "Без сети настройку форматирования изменить нельзя",
      forbidden: "Не сохранили: нет прав на эту настройку",
      refused: "Сервер отклонил изменение панели",
      unauthorized: "Не сохранили: нужно войти снова",
      unknown: "Неизвестно, сохранился ли вид панели",
      checking: "Проверяем вид панели…",
      unreachable: "Не проверили: нет связи",
      previous: "Вид панели прежний",
    },
    emoji: "Вставить эмодзи",
    preview: "Предпросмотр",
    edit: "К тексту",
    region: "Предпросмотр сообщения",
    linkLabel: "Текст ссылки",
    help: "Справка по Markdown",
    files: "Вложения",
    heading: "Заголовок",
    bold: "Полужирный",
    italic: "Курсив",
    strike: "Зачёркнутый",
    code: "Код",
    codeBlock: "Блок кода",
    quote: "Цитата",
    list: "Список",
    ordered: "Нумерованный список",
    link: "Вставить ссылку",
  },
};

export function composerLinkLabel(language: EntryLanguage) {
  return copy[language].linkLabel;
}

const icons = {
  mention:
    "M16 8v6c0 3 6 3 6-3a10 10 0 1 0-5 9M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  slash: "M16 3 8 21",
  camera: "M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  gallery: "M3 4h18v16H3zM3 17l5-5 4 3 4-6 5 7M8 8h.01",
  format:
    "M4 20l3 0M14 20l7 0M6.9 15l6.9 0M10.2 6.3l5.8 13.7M5 20l6 -16l2 0l7 16",
  emoji:
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm-4-8a4 4 0 0 0 8 0M9 9h.01M15 9h.01",
  preview:
    "M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Zm13 0a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z",
  pencil: "M4 20l4-.8L20 7l-3-3L5 16zm10-13 3 3",
  heading: "M5 5v14m12-14v14M5 12h12",
  bold: "M6 12h8a4 4 0 0 0 0-8H6v16h9a4 4 0 0 0 0-8H6",
  italic: "M11 4h8M5 20h8M15 4 9 20",
  strike:
    "M4 12h16m-3-5c-.5-2-2.6-3-5-3-2.7 0-5 1.3-5 3.5 0 1.8 2.2 2.9 5 3.5s5 1.8 5 4.5-2.3 4.5-5 4.5c-2.4 0-4.5-1-5-3",
  code: "m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18",
  codeBlock: "M4 4h16v16H4zm6 5-3 3 3 3m4-6 3 3-3 3",
  quote:
    "M10 11h-4a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1h3a1 1 0 0 1 1 1v6c0 2.667 -1.333 4.333 -4 5M19 11h-4a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1h3a1 1 0 0 1 1 1v6c0 2.667 -1.333 4.333 -4 5",
  list: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  ordered:
    "M9 6h11M9 12h11M9 18h11M3 4h1v4M3 12a1 1 0 1 1 2 0l-2 2h2M3 17h2l-1 1a1 1 0 0 1 0 2H3",
  link: "m10 14 4-4m-6 6-2 2a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0m4 4a3 3 0 0 0 4 0l4-4a3 3 0 0 0-4-4l-2 2",
  help: "M12 16h.01M12 11v2m10-1a10 10 0 1 0-20 0 10 10 0 0 0 20 0ZM12 7h.01",
};

function Icon({ name }: { name: keyof typeof icons }) {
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
      <path d={icons[name]} />
    </svg>
  );
}

const formats: ComposerFormat[] = [
  "bold",
  "italic",
  "strike",
  "code",
  "codeBlock",
  "heading",
  "quote",
  "list",
  "ordered",
  "link",
];
const markdownHelp = publishedLinkTarget(
  "https://docs.mattermost.com/end-user-guide/collaborate/format-messages",
);

type Tools = ReturnType<typeof useComposerTools>;
type Props = { language: EntryLanguage; tools: Tools; disabled: boolean };

export function ComposerFormatRow({
  language,
  tools,
  disabled,
  visible = tools?.formatting,
}: {
  language: EntryLanguage;
  tools?: Tools;
  disabled: boolean;
  visible?: boolean;
}) {
  if (!visible) return null;
  const text = copy[language];
  return (
    <fieldset
      ref={tools?.formattingRow}
      className="composer-format-row"
      aria-label={text.format}
    >
      {formats.map((action) => (
        <button
          type="button"
          key={action}
          data-tooltip={text[action]}
          aria-label={text[action]}
          disabled={disabled}
          onClick={() => tools?.format(action)}
        >
          <Icon name={action} />
        </button>
      ))}
      <span className="composer-markdown-help" data-tooltip={text.help}>
        {tools ? (
          <PublishedPostLink target={markdownHelp} label={text.help}>
            <Icon name="help" />
            <span className="draft-announcement">{text.help}</span>
          </PublishedPostLink>
        ) : (
          <span className="composer-help-placeholder">
            <Icon name="help" />
          </span>
        )}
      </span>
    </fieldset>
  );
}

export function ComposerFormattingStatus({ language, tools, disabled }: Props) {
  const text = copy[language];
  const attempt = tools.formattingAttempt;
  const message = attempt ? text.formattingStatus[attempt.kind] : "";
  const checking = attempt?.kind === "checking";
  const canCheck = checking || formattingNeedsRead(attempt);
  const failure =
    attempt?.kind === "offline" ||
    attempt?.kind === "forbidden" ||
    attempt?.kind === "unauthorized" ||
    attempt?.kind === "refused" ||
    formattingNeedsRead(attempt);
  const result = tools.formattingResult;
  return (
    <>
      <span className="draft-announcement" role="status">
        {tools.formattingAnnouncement && !checking
          ? message
          : result
            ? result.hidden
              ? text.formattingHidden
              : text.formattingShown
            : ""}
      </span>
      {tools.formattingUnknown && (
        <span className="draft-announcement" id={tools.formattingStatusId}>
          {text.formattingUnknown}
        </span>
      )}
      {message && (
        <div
          className={
            attempt?.kind === "slow"
              ? "draft-announcement"
              : "composer-formatting-status"
          }
          data-error={failure || undefined}
        >
          <p id={tools.formattingStatusId}>{message}</p>
          {canCheck && (
            <button
              type="button"
              aria-describedby={tools.formattingStatusId}
              aria-busy={checking || undefined}
              aria-disabled={checking || disabled || undefined}
              onClick={(event) => tools.verifyFormatting(event.currentTarget)}
            >
              {text.checkFormatting}
            </button>
          )}
        </div>
      )}
    </>
  );
}

const quickLabels = {
  ru: {
    mention: "Упомянуть участника",
    slash: "Ввести команду",
    camera: "Снять фото",
    gallery: "Открыть галерею",
  },
  en: {
    mention: "Mention someone",
    slash: "Start a command",
    camera: "Take a photo",
    gallery: "Open gallery",
  },
};

type QuickActions = {
  start?: (token: "@" | "/") => void;
  hasText: boolean;
  pick?: (media: "gallery" | "camera") => void;
  mediaEnabled: boolean;
  showMedia?: boolean;
};

export function ComposerAttachButton({
  label,
  describedBy,
  field,
  disabled,
  unavailable,
  choose,
}: {
  label: string;
  describedBy?: string;
  field: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
  unavailable?: boolean;
  choose: (onSelected?: () => void) => void;
}) {
  return (
    <button
      className="draft-attach"
      type="button"
      aria-label={label}
      aria-describedby={describedBy}
      data-tooltip={label}
      disabled={disabled}
      aria-disabled={unavailable || undefined}
      onClick={({ currentTarget: button }) => {
        if (unavailable) return;
        if (!isDesktop) {
          choose();
          return;
        }
        const original = field.current;
        button.focus({ preventScroll: true });
        choose(() => {
          if (
            original?.isConnected &&
            original === field.current &&
            !original.disabled &&
            !original.readOnly &&
            !original.hidden &&
            button.ownerDocument.activeElement === button
          )
            original.focus({ preventScroll: true });
        });
      }}
    >
      <DraftFileIcon name="attachment" />
    </button>
  );
}

export function ComposerToolButtons({
  language,
  tools,
  disabled,
  attachment,
  quick,
}: {
  language: EntryLanguage;
  tools?: Tools;
  disabled: boolean;
  attachment?: ReactNode;
  quick?: QuickActions;
}) {
  const text = copy[language];
  return (
    <div
      className="composer-tool-buttons"
      data-mobile-actions={quick ? true : undefined}
    >
      {!tools?.preview && (
        <>
          {quick &&
            (["mention", "slash", "camera", "gallery"] as const).map(
              (action) => {
                const media = action === "gallery" || action === "camera";
                if (media && !(quick.showMedia ?? quick.pick)) return null;
                return (
                  <button
                    key={action}
                    type="button"
                    aria-label={quickLabels[language][action]}
                    data-tooltip={quickLabels[language][action]}
                    disabled={disabled || (action === "slash" && quick.hasText)}
                    aria-disabled={(media && !quick.mediaEnabled) || undefined}
                    onClick={() => {
                      if (media) {
                        if (quick.mediaEnabled) quick.pick?.(action);
                      } else quick.start?.(action === "mention" ? "@" : "/");
                    }}
                  >
                    <Icon name={action} />
                  </button>
                );
              },
            )}
          {quick && attachment}
          <button
            type="button"
            aria-label={text.format}
            data-tooltip={text.format}
            ref={tools?.formattingButton}
            aria-expanded={tools?.formatting}
            aria-busy={tools?.formattingBusy || undefined}
            aria-disabled={tools?.formattingBlocked || undefined}
            aria-describedby={
              tools?.formattingUnknown ||
              (tools?.formattingAttempt &&
                text.formattingStatus[tools?.formattingAttempt.kind])
                ? tools?.formattingStatusId
                : undefined
            }
            disabled={disabled}
            onClick={(event) => tools?.toggleFormatting(event.currentTarget)}
          >
            <Icon name="format" />
          </button>
          {!quick && attachment}
          <button
            type="button"
            aria-label={text.emoji}
            data-tooltip={text.emoji}
            aria-haspopup="dialog"
            aria-expanded={Boolean(tools?.emoji)}
            disabled={disabled}
            onClick={(event) =>
              tools?.openEmoji(event.currentTarget, event.detail === 0)
            }
          >
            <Icon name="emoji" />
          </button>
        </>
      )}
      <button
        type="button"
        className="composer-preview-toggle"
        aria-label={tools?.preview ? text.edit : text.preview}
        data-tooltip={tools?.preview ? text.edit : text.preview}
        aria-pressed={tools?.preview ?? false}
        disabled={!tools?.preview && (disabled || !tools?.canPreview)}
        onClick={tools?.togglePreview}
      >
        <Icon name={tools?.preview ? "pencil" : "preview"} />
        <span>{tools?.preview ? text.edit : text.preview}</span>
      </button>
    </div>
  );
}

export type ComposerPreviewFile = { id: string; name: string; image?: boolean };

export function ComposerPreview({
  tools,
  language,
  message,
  files,
  inThread,
}: Pick<Props, "tools" | "language"> & {
  message: string;
  files: readonly ComposerPreviewFile[];
  inThread: boolean;
}) {
  if (!tools.preview) return null;
  const text = copy[language];
  return (
    <section
      className="composer-preview"
      tabIndex={-1}
      ref={tools.previewRef}
      aria-label={text.region}
    >
      <PublishedPostBody
        message={message.trim()}
        locale={language}
        authorName=""
        inThread={inThread}
      />
      {!!files.length && (
        <ul aria-label={text.files}>
          {files.map((file) => (
            <li key={file.id}>
              <DraftFileIcon name={file.image ? "image" : "document"} />
              <span>{file.name}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
