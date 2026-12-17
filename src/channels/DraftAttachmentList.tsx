import {
  type RefObject,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type {
  ImageSources,
  ImageTarget,
} from "../mattermost/account-image-sources.ts";
import { AttachmentWindow } from "./attachment-window.ts";
import type { DraftAttachment } from "./composer-attachments.ts";
import {
  composerFileCopy,
  draftFileFailure,
  draftFileName,
  draftFileNotice,
  draftFileSize,
} from "./composer-file-copy.ts";
import {
  type DraftFile,
  type DraftNotice,
  isFileTransferring,
} from "./composer-file-workspace.ts";
import { DraftFileIcon } from "./DraftFileIcon.tsx";
import { draftPreviewAccess } from "./draft-preview-access.ts";
import { AttachmentPreview } from "./PublishedAttachments.tsx";
import {
  canShowPicture,
  isPicture,
  type PublishedFile,
} from "./post-attachment-cards.ts";
import { useImageAddress } from "./use-image-address.ts";
import "./draft-attachments.css";

function serverFileId(file: DraftAttachment) {
  if (!("upload" in file)) return file.id;
  return file.upload.kind === "ready" ? file.upload.id : undefined;
}

function draftDescriptor(
  file: DraftAttachment,
  id: string,
  local: boolean,
): PublishedFile {
  if (!("upload" in file)) return { id, name: file.name ?? undefined };
  const upload = file.upload;
  if (!local && upload.kind === "ready" && upload.id === id) {
    return {
      id,
      name: upload.name,
      mimeType: upload.mimeType ?? file.document.mimeType ?? undefined,
      width: upload.width,
      height: upload.height,
      hasPreviewImage: upload.hasPreviewImage,
      archived: upload.archived,
    };
  }
  return {
    id,
    name: file.document.name,
    mimeType: file.document.mimeType ?? undefined,
  };
}

function transferPercent({ upload }: DraftFile) {
  if (upload.kind === "processing") return 100;
  if (upload.kind !== "reading") return undefined;
  const total = upload.length && BigInt(upload.length);
  return total
    ? Math.min(100, Number((BigInt(upload.bytesRead) * 100n) / total))
    : undefined;
}

function stateText(file: DraftFile, language: EntryLanguage, online: boolean) {
  const copy = composerFileCopy[language];
  const { upload } = file;
  const size = upload.kind === "ready" ? upload.size : file.document.size;
  const prefix = size === null ? "" : `${draftFileSize(size, language)} · `;
  if (upload.kind === "failed" || upload.kind === "selected") {
    const failure = prefix + draftFileFailure(file, language);
    const canRetry = upload.kind === "selected" || upload.failure.canRetry;
    return !online && canRetry
      ? `${failure}. ${copy.retryOffline}`
      : `${failure}.`;
  }
  if (upload.kind === "ready") return prefix + copy.ready;
  if (upload.kind === "processing") return prefix + copy.processing;
  const percent = transferPercent(file);
  return (
    prefix + copy.uploading + (percent === undefined ? "" : ` · ${percent} %`)
  );
}

type ImageAccount = {
  imageSources: ImageSources;
  lifetime: AbortSignal;
  online: boolean;
};
function DraftThumbnail({
  file,
  account,
}: {
  file: DraftAttachment;
  account: ImageAccount;
}) {
  const local = "upload" in file && file.upload.kind !== "ready";
  const workspace = "upload" in file ? file.workspace : undefined;
  const id =
    "upload" in file && file.upload.kind === "ready" ? file.upload.id : file.id;
  const access = local || account.online ? "obtain" : "cache";
  const source = useMemo<ImageTarget | undefined>(() => {
    if (local)
      return workspace === undefined
        ? undefined
        : { kind: "draft", workspace, file: id };
    return {
      kind: "attachment",
      request: {
        fileId: id,
        variant: "thumbnail",
        access,
        maxWidth: 128,
        maxHeight: 128,
      },
    };
  }, [local, workspace, id, access]);
  const { target, address } = useImageAddress(
    account.imageSources,
    source,
    account.lifetime,
  );
  const [failed, setFailed] = useState<string>();
  return (
    <span className="draft-attachment__thumbnail" ref={target}>
      {address && failed !== address.url ? (
        <img
          src={address.url}
          alt=""
          onError={() => {
            setFailed(address.url);
          }}
        />
      ) : (
        <DraftFileIcon name="image" />
      )}
    </span>
  );
}

type TileActions = Pick<
  Props<DraftAttachment>,
  "online" | "language" | "disabled" | "holdId" | "imageAccount"
> & {
  file: DraftAttachment;
  open(button: HTMLButtonElement): void;
  remove(button: HTMLButtonElement): Promise<void>;
  retry(): Promise<boolean>;
};

function AttachmentTile({
  file,
  imageAccount,
  language,
  online,
  disabled,
  holdId,
  open,
  remove,
  retry,
}: TileActions) {
  const label = composerFileCopy[language];
  const selected = "upload" in file ? file : null;
  const retained = "upload" in file ? null : file;
  const unknown = retained !== null && retained.name === null;
  const name = selected
    ? draftFileName(selected)
    : (retained?.name ?? label.unknownName);
  const upload = selected?.upload;
  const active = selected !== null && isFileTransferring(selected);
  const failed = upload?.kind === "failed" || upload?.kind === "selected";
  const percent = selected ? transferPercent(selected) : undefined;
  const description = selected
    ? stateText(selected, language, online)
    : unknown
      ? label.unknownDetails
      : retained?.size == null
        ? ""
        : draftFileSize(String(retained.size), language);
  // A provider can omit its size until the server confirms the upload.
  // Reserve using a fixed size label throughout that selection.
  const longestStatus =
    selected && !failed
      ? (selected.document.size === null
          ? language === "ru"
            ? "1023,9 МБ"
            : "1023.9 MB"
          : draftFileSize(selected.document.size, language)) +
        " · " +
        label.uploading +
        " · 100 %"
      : undefined;
  const pane = useContext(AttachmentWindow);
  const local = selected?.workspace !== undefined && upload?.kind !== "ready";
  const descriptor = draftDescriptor(
    file,
    upload?.kind === "ready" ? upload.id : file.id,
    local,
  );
  const image = isPicture(
    descriptor,
    local ? pane?.connection.draftImageFormats : undefined,
  );
  const canOpen =
    pane?.canOpenFile(descriptor, local) &&
    (!local || !!pane.connection.openDraftPreview);
  const imagePreview =
    imageAccount &&
    (pane ? canShowPicture(descriptor, pane.connection, local) : image);
  const content = (
    <>
      {imagePreview ? (
        <DraftThumbnail account={imageAccount} file={file} />
      ) : (
        <DraftFileIcon name={image ? "image" : "document"} />
      )}
      <span>{name}</span>
    </>
  );
  const status = useId();
  const close = useRef<HTMLButtonElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const restoreRetry = useRef(false);
  useLayoutEffect(() => {
    if (!failed && restoreRetry.current) {
      restoreRetry.current = false;
      close.current?.focus({ preventScroll: true });
    }
  }, [failed]);
  return (
    <li
      className="draft-attachment"
      data-draft-file={file.id}
      data-thumbnail={Boolean(imagePreview) || undefined}
      data-state={active ? "uploading" : failed ? "failed" : "ready"}
    >
      <button
        className="draft-attachment__name"
        disabled={!canOpen}
        type="button"
        aria-describedby={description ? status : undefined}
        onClick={(event) => open(event.currentTarget)}
      >
        {content}
      </button>
      <button
        ref={close}
        className="draft-attachment__remove"
        type="button"
        aria-disabled={disabled || undefined}
        aria-describedby={holdId}
        aria-label={
          unknown
            ? label.removeUnknown
            : active
              ? label.cancel(name)
              : label.remove(name)
        }
        onClick={(event) => {
          if (!disabled) void remove(event.currentTarget);
        }}
      >
        <DraftFileIcon name="close" />
      </button>
      {description && (
        <span
          className="draft-attachment__status"
          data-measured={longestStatus ? true : undefined}
          id={status}
        >
          <span>
            {failed && <DraftFileIcon name="failure" />}
            {description}
          </span>
          {longestStatus && (
            <span aria-hidden="true" className="draft-attachment__measure">
              {longestStatus}
            </span>
          )}
        </span>
      )}
      {active && (
        <div
          className="draft-attachment__progress"
          role="progressbar"
          aria-label={label.uploadLabel(name)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={
            upload?.kind === "processing" ? label.processing : undefined
          }
        >
          <span style={{ width: `${percent ?? 0}%` }} />
        </div>
      )}
      {(upload?.kind === "selected" ||
        (upload?.kind === "failed" && upload.failure.canRetry)) && (
        <button
          ref={retryButton}
          className="draft-attachment__retry"
          type="button"
          aria-label={label.retryName(name)}
          aria-describedby={holdId ? `${status} ${holdId}` : status}
          aria-disabled={!online || disabled || undefined}
          onClick={() => {
            if (!online || disabled) return;
            restoreRetry.current =
              document.activeElement === retryButton.current;
            void retry().then((started) => {
              if (!started) restoreRetry.current = false;
            });
          }}
        >
          {label.retry}
        </button>
      )}
    </li>
  );
}

type Props<File extends DraftAttachment> = {
  imageAccount?: ImageAccount;
  channelId: string;
  language: EntryLanguage;
  thread: boolean;
  online: boolean;
  disabled: boolean;
  holdId?: string;
  files: File[];
  notice: DraftNotice | null;
  field: RefObject<HTMLTextAreaElement | null>;
  remove(file: File): Promise<boolean>;
  retry(file: File): Promise<boolean>;
};

export function DraftAttachmentList<File extends DraftAttachment>({
  imageAccount,
  channelId,
  language,
  thread,
  online,
  disabled,
  holdId,
  files,
  notice,
  field,
  remove,
  retry,
}: Props<File>) {
  const label = composerFileCopy[language];
  const list = useRef<HTMLUListElement>(null);
  const pane = useContext(AttachmentWindow);
  const access = draftPreviewAccess(
    pane?.connection.lifetime ?? pane?.connection,
  );
  const denied = useSyncExternalStore(access.subscribe, access.snapshot);
  const row = useId();
  const close = pane?.close;
  useLayoutEffect(() => () => close?.(row), [close, row]);
  const detail = pane?.selected?.row === row ? pane.selected : null;
  const selected = detail && files.find(({ id }) => id === detail.fileId);
  useLayoutEffect(() => {
    if (detail && !selected) close?.(row);
  }, [detail, selected, close, row]);
  const openDraft = pane?.connection.openDraftPreview;
  const local =
    selected && detail?.draftWorkspace !== undefined ? detail : null;
  const [held, setHeld] = useState<{
    selection: NonNullable<typeof detail>;
    source: { id: string; workspace?: number } | null;
  }>();
  useEffect(() => {
    if (!local || local.draftWorkspace === undefined) return;
    const owner = new AbortController();
    const finish = (source: { id: string; workspace?: number } | null) => {
      if (!owner.signal.aborted) setHeld({ selection: local, source });
    };
    if (openDraft)
      void openDraft(local.draftWorkspace, local.fileId, owner.signal).then(
        finish,
        () => finish(null),
      );
    else finish(null);
    return () => owner.abort();
  }, [local, openDraft]);
  const source = local
    ? held?.selection === local
      ? held.source
      : undefined
    : selected
      ? { id: serverFileId(selected) ?? selected.id, workspace: undefined }
      : undefined;
  const workspace = source?.workspace;
  const serverKey =
    source && workspace === undefined ? `${channelId}/${source.id}` : undefined;
  const images =
    imageAccount ??
    (pane?.connection.imageSources && pane.connection.lifetime
      ? {
          imageSources: pane.connection.imageSources,
          lifetime: pane.connection.lifetime,
          online: pane.online,
        }
      : undefined);
  const preview =
    selected && source
      ? draftDescriptor(selected, source.id, workspace !== undefined)
      : undefined;
  return (
    <>
      {notice && (
        <p className="draft-attachment-note">
          {notice.kind === "refused" && <DraftFileIcon name="failure" />}
          <span>{draftFileNotice(notice, language)}</span>
        </p>
      )}
      {files.length > 0 && (
        <ul
          ref={list}
          className="draft-attachments"
          aria-label={thread ? label.replyFiles : label.messageFiles}
        >
          {files.map((file, index) => (
            <AttachmentTile
              imageAccount={
                denied.has(`${channelId}/${serverFileId(file)}`)
                  ? undefined
                  : images
              }
              key={file.id}
              file={file}
              language={language}
              online={online}
              disabled={disabled}
              holdId={holdId}
              open={(button) =>
                pane?.open(
                  row,
                  file.id,
                  button,
                  "upload" in file && file.upload.kind !== "ready"
                    ? file.workspace
                    : undefined,
                )
              }
              remove={async (trigger) => {
                const input = field.current;
                const restore = document.activeElement === trigger;
                const adjacent = files[index + 1]?.id ?? files[index - 1]?.id;
                if (!(await remove(file)) || !restore || !input) return;
                requestAnimationFrame(() => {
                  if (
                    field.current !== input ||
                    !input.isConnected ||
                    (document.activeElement !== trigger &&
                      document.activeElement !== document.body)
                  )
                    return;
                  const tile = adjacent
                    ? list.current?.querySelector(
                        `[data-draft-file="${adjacent}"]`,
                      )
                    : undefined;
                  const button = tile?.querySelector<HTMLButtonElement>(
                    'button:enabled:not([aria-disabled="true"])',
                  );
                  (button || input).focus({ preventScroll: true });
                });
              }}
              retry={() => retry(file)}
            />
          ))}
        </ul>
      )}
      {local && held?.selection === local && held.source === null && (
        <p role="alert" className="draft-attachment-note">
          {label.unavailable}
        </p>
      )}
      {pane && detail && preview && (
        <AttachmentPreview
          key={detail.fileId}
          file={preview}
          workspace={workspace}
          postId={workspace === undefined ? undefined : null}
          language={language}
          fallback={label.unknownName}
          cacheDenied={serverKey !== undefined && denied.has(serverKey)}
          read={(signal) => {
            const read = async () =>
              (await pane.connection.readChannelFile?.(
                channelId,
                preview.id,
                signal,
              )) ?? null;
            return serverKey ? access.read(serverKey, signal, read) : read();
          }}
          selection={detail}
          window={pane}
        />
      )}
    </>
  );
}
