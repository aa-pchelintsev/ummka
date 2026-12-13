import type { EntryLanguage } from "../entry/language.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { pictureFormats } from "../mattermost/picture-formats.ts";

type Observation = NonNullable<LocalPost["attachments"]>;
export type PublishedFile = NonNullable<Observation["files"]>[number];

export function cardFiles(observation: Observation): PublishedFile[] {
  if (observation.redactedFileCount) return [];
  const files = new Map(observation.files?.map((file) => [file.id, file]));
  const result = (observation.fileIds ?? []).map((id) => {
    const file = files.get(id) ?? { id };
    files.delete(id);
    return file;
  });
  return result.concat([...files.values()]);
}

export const attachmentCopy = {
  en: {
    file: "Attachment",
    open: "Open attachment",
    details: "File details",
    inThread: "thread in",
    onServer: "details on server",
    close: "Close",
    archived: "Archived",
    pending: "Getting file details",
    idle: "The request was cancelled. You can fetch the details again.",
    ready: "You’re online. You can fetch the file details.",
    cancel: "Cancel request",
    denied: "You don’t have access to this file.",
    gone: "The message or file is no longer on the server.",
    offline: "File details aren’t saved on this device.",
    unavailable: "File details are unavailable.",
    failure: "Couldn’t load file details.",
    openFailure: "Couldn’t open the file.",
    previewFailure: "Couldn’t load the preview.",
    previewOffline: "The preview isn’t saved on this device.",
    retry: "Try again",
    load: "Load details",
    units: ["B", "KB", "MB", "GB", "TB"],
    hidden: {
      one: "hidden attachment",
      few: "hidden attachments",
      other: "hidden attachments",
    },
  },
  ru: {
    file: "Вложение",
    open: "Открыть вложение",
    details: "Сведения о файле",
    inThread: "тред в",
    onServer: "сведения на сервере",
    close: "Закрыть",
    archived: "В архиве",
    pending: "Получаем сведения о файле",
    idle: "Запрос отменён. Получить сведения можно снова.",
    ready: "Связь есть — сведения можно получить.",
    cancel: "Отменить запрос",
    denied: "Нет доступа к файлу.",
    gone: "Сообщение или файл удалили на сервере.",
    offline: "Сведения о файле ещё не сохранены на устройстве.",
    unavailable: "Сведения о файле недоступны.",
    failure: "Не удалось загрузить сведения о файле.",
    openFailure: "Не удалось открыть файл.",
    previewFailure: "Не удалось загрузить предпросмотр.",
    previewOffline: "Предпросмотр ещё не сохранён на устройстве.",
    retry: "Повторить",
    load: "Загрузить сведения",
    units: ["Б", "КБ", "МБ", "ГБ", "ТБ"],
    hidden: {
      one: "скрытое вложение",
      few: "скрытых вложения",
      other: "скрытых вложений",
    },
  },
} as const;

function fileExtension(file: PublishedFile) {
  return (
    file.extension?.trim() || /\.([^./]+)$/.exec(file.name ?? "")?.[1]
  )?.toLowerCase();
}

export function isReadablePdf(file: PublishedFile) {
  return (
    !file.archived &&
    (file.mimeType === "application/pdf" || fileExtension(file) === "pdf")
  );
}

function isGif(file: PublishedFile) {
  return (
    file.mimeType?.toLowerCase() === "image/gif" ||
    fileExtension(file) === "gif"
  );
}

export function isPicture(
  file: PublishedFile,
  formats: readonly string[] = pictureFormats,
) {
  if (file.archived) return false;
  if (isGif(file)) return formats.includes("gif");
  if (file.hasPreviewImage === false) return false;
  const type = file.mimeType?.toLowerCase();
  const ext = fileExtension(file);
  const suffix = ext === "jpg" ? "jpeg" : ext === "tif" ? "tiff" : ext;
  return Boolean(
    (suffix && formats.includes(suffix)) ||
      (type?.startsWith("image/") && formats.includes(type.slice(6))),
  );
}

function textFormat(file: PublishedFile) {
  if (file.archived) return;
  const ext = fileExtension(file);
  if (ext === "md" || ext === "csv") return ext;
  if (file.mimeType === "text/markdown") return "md";
  if (file.mimeType === "text/csv") return "csv";
}

export function videoMime(file: PublishedFile) {
  if (file.archived) return;
  const type = file.mimeType?.split(";")[0].trim().toLowerCase();
  if (type && type !== "application/octet-stream") {
    if (type === "video/x-m4v") return "video/mp4";
    return ["video/mp4", "video/quicktime", "video/webm", "video/ogg"].includes(
      type,
    )
      ? type
      : undefined;
  }
  switch (fileExtension(file)) {
    case "mp4":
    case "m4v":
      return "video/mp4";
    case "mov":
      return "video/quicktime";
    case "webm":
      return "video/webm";
    case "ogv":
      return "video/ogg";
  }
}
type PreviewHost = {
  openMessageVideo?: unknown;
  canReadImagePreviews: boolean;
  draftImageFormats: readonly string[];
  canInferPublishedImagePreview: boolean;
  canReadPdf: boolean;
  readMessageDocument?: unknown;
  saveMessageFile?: unknown;
};

export function canShowPicture(
  file: PublishedFile,
  host: Pick<
    PreviewHost,
    | "canReadImagePreviews"
    | "draftImageFormats"
    | "canInferPublishedImagePreview"
  >,
  local = false,
) {
  if (local) return isPicture(file, host.draftImageFormats);
  if (!host.canReadImagePreviews || file.archived) return false;
  if (videoMime(file) || isReadablePdf(file) || textFormat(file)) return false;
  // Mattermost generates a still preview for animated GIFs but clears the flag.
  if (file.hasPreviewImage || isGif(file)) return true;
  if (host.canInferPublishedImagePreview && isPicture(file)) return true;

  // Upload sessions report decoded dimensions and omit the preview flag.
  // SVG dimensions describe a vector.
  const mime = file.mimeType?.toLowerCase();
  return (
    file.hasPreviewImage !== false &&
    (file.width ?? 0) > 0 &&
    (file.height ?? 0) > 0 &&
    mime !== "image/svg+xml" &&
    fileExtension(file) !== "svg" &&
    (mime?.startsWith("image/") === true || isPicture(file))
  );
}

export function filePreview(
  file: PublishedFile,
  host: PreviewHost,
  local = false,
) {
  if (host.openMessageVideo && videoMime(file)) return "video";
  if (canShowPicture(file, host, local)) return "picture";
  if (host.canReadPdf && isReadablePdf(file)) return "pdf";
  return host.readMessageDocument ? textFormat(file) : undefined;
}

export function canOpenAttachment(
  file: PublishedFile,
  host: PreviewHost,
  local = false,
) {
  // Resolve an untyped descriptor only if the host can act on its result.
  return Boolean(
    host.saveMessageFile ||
      filePreview(file, host, local) ||
      (!file.mimeType &&
        !fileExtension(file) &&
        ((local ? host.draftImageFormats.length : host.canReadImagePreviews) ||
          host.canReadPdf ||
          host.readMessageDocument ||
          host.openMessageVideo)),
  );
}

export function attachmentName(
  file: PublishedFile,
  position: number,
  language: EntryLanguage,
) {
  return file.name?.trim() || `${attachmentCopy[language].file} ${position}`;
}

export function attachmentExcerpt(
  attachments: Observation | undefined,
  language: EntryLanguage,
) {
  if (!attachments) return "";
  return cardFiles(attachments)
    .map((file, index) => attachmentName(file, index + 1, language))
    .join(", ")
    .replace(/\s+/gu, " ");
}

const numbers = {
  en: new Intl.NumberFormat("en", { maximumFractionDigits: 1 }),
  ru: new Intl.NumberFormat("ru", { maximumFractionDigits: 1 }),
};
const plurals = {
  en: new Intl.PluralRules("en"),
  ru: new Intl.PluralRules("ru"),
};
export function hiddenFiles(count: number, language: EntryLanguage) {
  const form = plurals[language].select(count);
  return `${numbers[language].format(count)} ${attachmentCopy[language].hidden[form === "one" || form === "few" ? form : "other"]}`;
}
export function attachmentSize(bytes: number, language: EntryLanguage) {
  const units = attachmentCopy[language].units;
  if (bytes === 0) return `0 ${units[0]}`;
  if (bytes < 1024 * 1024)
    return `${Math.max(1, Math.round(bytes / 1024))} ${units[1]}`;
  let value = bytes / (1024 * 1024);
  let unit = 2;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${numbers[language].format(value)} ${units[unit]}`;
}

export function hasDetails(file: PublishedFile) {
  return Boolean(
    file.name?.trim() ||
      file.extension?.trim() ||
      file.mimeType?.trim() ||
      file.size !== undefined ||
      (file.width && file.height) ||
      file.archived,
  );
}
