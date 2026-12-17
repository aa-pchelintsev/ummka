import { readFileSync } from "node:fs";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform.ts";
import { installAbortSignalMethods } from "../device/abort-signal.ts";
import type { EntryLanguage } from "../entry/language.ts";
import { CachedPdfError } from "../mattermost/cached-pdf.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { createOriginalObservations } from "../mattermost/observed-original.ts";
import { pictureFormats } from "../mattermost/picture-formats.ts";
import { AttachmentWindow } from "./attachment-window.ts";
import { ChannelFilesPanel } from "./ChannelFilesPanel.tsx";
import { ChannelTimeline } from "./ChannelTimeline.tsx";
import { ImageStage, MediaDownloads } from "./MediaViewer.tsx";
import type { ReaderConnection } from "./PdfReader.tsx";
import { MediaPreferences } from "./PostImageDisclosure.tsx";
import {
  ChannelFileCard,
  useAttachmentWindow,
} from "./PublishedAttachments.tsx";
import type { PdfDocument } from "./pdf-layout.ts";
import { pdfViewportFixture } from "./pdf-viewport.test-utils.ts";
import type { PublishedFile } from "./post-attachment-cards.ts";
import { useWorkspaceBack } from "./use-workspace-back.ts";
import "./workspace-dom.test-utils.ts";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));

const a = "a".repeat(26),
  b = "b".repeat(26),
  c = "c".repeat(26);
const room = "k".repeat(26);
const end = { kind: "end" } as const;
function message(attachments: LocalPost["attachments"], index = 0): LocalPost {
  return {
    id: `${index}`.padStart(26, "p"),
    channelId: room,
    userId: "u".repeat(26),
    rootId: null,
    createAt: index,
    updateAt: index,
    editAt: 0,
    message: "",
    messageSource: null,
    hashtags: "",
    isPinned: false,
    type: "",
    attachments,
  };
}
function Timeline({
  rows,
  connected,
  scope,
  owner,
  language,
  resultFile,
}: {
  rows: LocalPost[];
  connected: boolean;
  scope: string;
  resultFile?: string;
  owner: Pick<
    Parameters<typeof useAttachmentWindow>[0],
    "connection" | "sessionIssue"
  >;
  language: EntryLanguage;
}) {
  const files = useAttachmentWindow(
    { ...owner, online: connected },
    scope,
    "# General",
    resultFile,
  );
  useWorkspaceBack(files.backOwner ?? false, null);
  return (
    <AttachmentWindow value={files}>
      <ChannelTimeline
        channelId={room}
        page={{
          posts: rows,
          older: end,
          newer: end,
          firstInaccessiblePostTime: 0,
        }}
        locale={language}
        timeZone="UTC"
        author={() => undefined}
        offline={!connected}
      />
    </AttachmentWindow>
  );
}
function setup(
  posts: LocalPost[],
  language: EntryLanguage = "en",
  online = true,
  reader: Omit<
    Parameters<typeof useAttachmentWindow>[0]["connection"],
    "readPostFiles"
  > = {
    observeOriginal: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
  },
  resultFile?: string,
  allowDownload = true,
) {
  const readPostFiles =
    vi.fn<
      (
        _room: string,
        _post: string,
        _signal?: AbortSignal,
      ) => Promise<PublishedFile[]>
    >();
  const sessionIssue = vi.fn();
  const connection = {
    readPostFiles,
    readMessageDocument: vi.fn().mockResolvedValue("# Sample document"),
    ...reader,
  };
  const owner = { connection, sessionIssue };
  const result = render(
    <Timeline
      owner={owner}
      language={language}
      rows={posts}
      connected={online}
      resultFile={resultFile}
      scope="first"
    />,
    {
      wrapper: ({ children }) => (
        <MediaDownloads value={allowDownload}>{children}</MediaDownloads>
      ),
    },
  );
  return {
    readPostFiles,
    sessionIssue,
    change: (
      rows: LocalPost[],
      connected = online,
      scope = "first",
      newReader?: ReaderConnection & {
        canReadImagePreviews: boolean;
        draftImageFormats: readonly string[];
        canInferPublishedImagePreview: boolean;
        canReadPdf: boolean;
      },
    ) =>
      result.rerender(
        <Timeline
          owner={
            newReader
              ? { connection: { readPostFiles, ...newReader }, sessionIssue }
              : owner
          }
          language={language}
          rows={rows}
          connected={connected}
          scope={scope}
        />,
      ),
  };
}
beforeEach(() => {
  // jsdom has no layout. The real WebViews check visibility and focus independently.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    () => [new DOMRect(0, 0, 100, 30)] as unknown as DOMRectList,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("renders only server-observed cards, orders by identity, and restores the chosen duplicate offline", async () => {
  const post = message({
    fileIds: [b, a],
    files: [
      { id: a, name: "same.md", size: 1024, mimeType: "text/plain" },
      {
        id: c,
        name: "photo.png",
        mimeType: "image/png",
        width: 20,
        height: 30,
      },
      { id: b, name: "same.md", size: 0, archived: true },
    ],
  });
  const f = setup([post], "ru", false);
  const cards = screen.getAllByRole("button", { name: /Открыть вложение/ });
  expect(cards.map((el) => el.dataset.fileId)).toEqual([b, a, c]);
  expect(cards[0].getAttribute("aria-label")).toContain("0 Б, В архиве");
  fireEvent.click(cards[1]);
  const modal = screen.getByRole("dialog", { name: "same.md" });
  expect(
    await within(modal).findByRole("heading", { name: "Sample document" }),
  ).toBeTruthy();
  const close = within(modal).getByRole("button", { name: "Закрыть" });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(cards[1]));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(f.readPostFiles).not.toHaveBeenCalled();
});

test("60 file-only posts do not fetch before activation and the open reads only the requested file", async () => {
  const rows = Array.from({ length: 60 }, (_, i) =>
    message({ fileIds: [a, b] }, i),
  );
  const f = setup(rows);
  expect(
    screen.getAllByRole("button", { name: /Open attachment/ }),
  ).toHaveLength(120);
  expect(f.readPostFiles).not.toHaveBeenCalled();
  f.readPostFiles.mockResolvedValueOnce([
    { id: b, name: "two.txt" },
    { id: a, name: "first.md" },
  ]);
  const trigger = screen.getAllByRole("button", {
    name: "Open attachment 1, details on server",
  })[0];
  fireEvent.click(trigger);
  expect(await screen.findByRole("dialog", { name: "first.md" })).toBeTruthy();
  expect(f.readPostFiles).toHaveBeenCalledTimes(1);
  expect(f.readPostFiles).toHaveBeenCalledWith(
    room,
    trigger.closest("article")?.dataset.postId,
    expect.any(AbortSignal),
  );
  expect(screen.queryByText("two.txt")).toBeNull();
});

test("a newer redaction erases the open file, returns to the row, and cannot resurrect it after refresh", async () => {
  const post = message({ fileIds: [a] });
  const f = setup([post], "ru");
  let done!: (value: PublishedFile[]) => void;
  f.readPostFiles.mockReturnValueOnce(
    new Promise((resolve) => {
      done = resolve;
    }),
  );
  const button = screen.getByRole("button", { name: /Открыть вложение/ });
  fireEvent.click(button);
  const observed = f.readPostFiles.mock.calls[0][2];
  const row = button.closest("article");
  f.change([
    message({
      redactedFileCount: 2,
      fileIds: [a],
      files: [{ id: a, name: "redacted.txt" }],
    }),
  ]);
  expect(screen.getByText("2 скрытых вложения")).toBeTruthy();
  expect(screen.queryByText("redacted.txt")).toBeNull();
  expect(observed?.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => done([{ id: a, name: "earlier.txt" }]));
  expect(screen.queryByText("earlier.txt")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(row));
  f.change([post]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(f.readPostFiles).toHaveBeenCalledTimes(1);
});

test("distinguishes missing, forbidden, retryable errors and offline metadata", async () => {
  const post = message({ fileIds: [a] });
  const f = setup([post], "en", false);
  const trigger = () => screen.getByRole("button", { name: /Open attachment/ });
  fireEvent.click(trigger());
  expect(
    screen.getByText("File details aren’t saved on this device."),
  ).toBeTruthy();
  expect(f.readPostFiles).not.toHaveBeenCalled();
  f.change([post], true);
  expect(f.readPostFiles).not.toHaveBeenCalled();
  f.readPostFiles.mockRejectedValueOnce(new TypeError("network"));
  fireEvent.click(screen.getByRole("button", { name: "Load details" }));
  expect(await screen.findByText("Couldn’t load file details.")).toBeTruthy();
  f.readPostFiles.mockResolvedValueOnce([]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("File details are unavailable.")).toBeTruthy();
  const close = screen.getByRole("button", { name: "Close" });
  close.focus();
  fireEvent.click(close);
  await waitFor(() => expect(document.activeElement).toBe(trigger()));
  f.readPostFiles.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.click(trigger());
  expect(
    await screen.findByText("You don’t have access to this file."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  const dismiss = screen.getByRole("button", { name: "Close" });
  dismiss.focus();
  fireEvent.keyDown(dismiss, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger()));
  f.readPostFiles.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 404 })),
  );
  fireEvent.click(trigger());
  expect(
    await screen.findByText("The message or file is no longer on the server."),
  ).toBeTruthy();
  expect(f.readPostFiles).toHaveBeenCalledTimes(4);
});

test("ignores an old selection after another card or account has taken focus", async () => {
  const post = message({ fileIds: [a, b] });
  const f = setup([post]);
  let done!: (value: PublishedFile[]) => void;
  f.readPostFiles.mockReturnValueOnce(
    new Promise((resolve) => {
      done = resolve;
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: /Open attachment 1/ }));
  const one = f.readPostFiles.mock.calls[0][2];
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  f.readPostFiles.mockResolvedValueOnce([{ id: b, name: "second.md" }]);
  fireEvent.click(screen.getByRole("button", { name: /Open attachment 2/ }));
  const dialog = await screen.findByRole("dialog", { name: "second.md" });
  await act(async () => done([{ id: a, name: "old.txt" }]));
  expect(one?.aborted).toBe(true);
  expect(screen.queryByText("old.txt")).toBeNull();
  expect(document.activeElement).toBe(
    within(dialog).getByRole("button", { name: "Close" }),
  );
  f.change([post], true, "other-account");
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => {});
  expect(document.activeElement).toBe(document.body);
});

test("cancelling an in-flight metadata read keeps the dialog open and discards its late response", async () => {
  const f = setup([message({ fileIds: [a] })]);
  let deliver!: (files: PublishedFile[]) => void;
  f.readPostFiles.mockReturnValueOnce(
    new Promise((resolve) => {
      deliver = resolve;
    }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Open attachment 1, details on server",
    }),
  );
  const signal = f.readPostFiles.mock.calls[0][2];
  fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
  expect(signal?.aborted).toBe(true);
  await act(async () => deliver([{ id: a, name: "obsolete" }]));
  expect(screen.queryByText("obsolete")).toBeNull();
  f.readPostFiles.mockResolvedValueOnce([
    { id: a, name: "report.md", mimeType: "text/markdown" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Load details" }));
  const details = await screen.findByRole("dialog", { name: "report.md" });
  expect(
    await within(details).findByRole("heading", { name: "Sample document" }),
  ).toBeTruthy();
  f.change([message({ fileIds: [a] })], false);
  expect(screen.getByRole("dialog", { name: "report.md" })).toBeTruthy();
});

test("announces the server-details cue in the language of an unnamed attachment", () => {
  setup([message({ fileIds: [a] })], "ru");
  expect(
    screen.getByRole("button", {
      name: "Открыть вложение 1, сведения на сервере",
    }),
  ).toBeTruthy();
});
const pdf = () =>
  message({
    fileIds: [a],
    files: [{ id: a, name: "Roadmap.pdf", extension: "PDF" }],
  });
const pdfTrigger = () =>
  screen.getByRole("button", { name: /Open attachment Roadmap/ });
function readerFixture(present: () => Promise<boolean>) {
  const doc: PdfDocument = {
    pages: 4,
    readPageSize: vi.fn(),
    readPage: vi.fn(),
    renderPageRegion: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const acquire = vi
    .fn<Parameters<typeof createOriginalObservations>[1]>()
    .mockResolvedValue({ status: "ready", size: 12n });
  const observations = createOriginalObservations(present, acquire);
  const connection = {
    observeOriginal: observations.observe,
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi
      .fn<ReaderConnection["openCachedPdf"]>()
      .mockResolvedValue(doc),
    saveCachedAttachment: vi
      .fn<NonNullable<ReaderConnection["saveCachedAttachment"]>>()
      .mockResolvedValue("saved"),
  };
  return { connection, acquire, doc };
}

test("a cold offline cached PDF opens from its actual timeline card, offers a local save, and restores focus", async () => {
  const r = readerFixture(async () => true);
  setup([pdf()], "en", false, r.connection);
  const trigger = pdfTrigger();
  fireEvent.click(trigger);
  const documentPane = await screen.findByRole("document", {
    name: /Pages of/,
  });
  expect(document.activeElement).toBe(documentPane);
  expect(screen.getByRole("dialog", { name: "Roadmap.pdf" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save file…" }));
  await waitFor(() =>
    expect(r.connection.saveCachedAttachment).toHaveBeenCalledWith(
      pdf().id,
      a,
      "Roadmap.pdf",
      expect.any(AbortSignal),
      false,
    ),
  );
  fireEvent.keyDown(documentPane, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(r.acquire).not.toHaveBeenCalled();
  expect(r.doc.close).toHaveBeenCalledTimes(1);
});
test("returning online after an offline miss waits for a click", async () => {
  const r = readerFixture(async () => false);
  const ui = setup([pdf()], "en", false, r.connection);
  fireEvent.click(pdfTrigger());
  await screen.findByText("Reconnect to get the file.");
  ui.change([pdf()], true);
  expect(r.acquire).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Get file" }));
  await screen.findByRole("document", { name: /Pages of/ });
  expect(r.acquire).toHaveBeenCalledTimes(1);
});
test("the open PDF owns zoom while downloading and applies it to the first page", async () => {
  const r = readerFixture(async () => false);
  let finish!: (value: { status: "ready"; size: bigint }) => void;
  r.acquire.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  setup([pdf()], "en", true, r.connection);
  fireEvent.click(pdfTrigger());
  await screen.findByRole("button", { name: /Cancel download of/ });
  const command = () =>
    document.dispatchEvent(
      new CustomEvent("ummka-zoom", { cancelable: true, detail: "zoom-in" }),
    );
  act(() => {
    expect(command()).toBe(false);
  });
  await act(async () => finish({ status: "ready", size: 12n }));
  expect(
    await screen.findByRole("button", { name: "Zoom 125 %, Fit to width" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(command()).toBe(true);
});

test("an online miss starts once, closing detaches, and reopening reuses the in-flight account transfer", async () => {
  const r = readerFixture(async () => false);
  let finish!: (value: { status: "ready"; size: bigint }) => void;
  r.acquire.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  setup([pdf()], "en", true, r.connection);
  fireEvent.click(pdfTrigger());
  await screen.findByRole("button", { name: /Cancel download of/ });
  expect(r.acquire).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(pdfTrigger());
  await screen.findByRole("button", { name: /Cancel download of/ });
  expect(r.acquire).toHaveBeenCalledTimes(1);
  const close = screen.getByRole("button", { name: "Close" });
  close.focus();
  await act(async () => finish({ status: "ready", size: 12n }));
  await screen.findByRole("document", { name: /Pages of/ });
  expect(document.activeElement).toBe(close);
});
test("a late document open after redaction closes the native handle without painting or exposing the title", async () => {
  const r = readerFixture(async () => true);
  let publish!: (doc: PdfDocument) => void;
  r.connection.openCachedPdf.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        publish = resolve;
      }),
  );
  const ui = setup([pdf()], "en", false, r.connection);
  fireEvent.click(pdfTrigger());
  await waitFor(() =>
    expect(r.connection.openCachedPdf).toHaveBeenCalledTimes(1),
  );
  ui.change([message({ redactedFileCount: 1 })]);
  expect(r.connection.openCachedPdf.mock.calls[0]?.[2]?.aborted).toBe(true);
  await act(async () => publish(r.doc));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Roadmap.pdf")).toBeNull();
  expect(r.doc.close).toHaveBeenCalledTimes(1);
  expect(r.doc.renderPageRegion).not.toHaveBeenCalled();
});

test("replacing the account closes the open PDF even when the address and file ID match", async () => {
  const old = readerFixture(async () => true);
  const next = readerFixture(async () => true);
  const ui = setup([pdf()], "en", false, old.connection);
  fireEvent.click(pdfTrigger());
  await screen.findByRole("document", { name: /Pages of/ });
  ui.change([pdf()], false, "first", next.connection);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(old.doc.close).toHaveBeenCalledTimes(1);
  expect(next.connection.openCachedPdf).not.toHaveBeenCalled();
  fireEvent.click(pdfTrigger());
  await screen.findByRole("document", { name: /Pages of/ });
  expect(next.connection.openCachedPdf).toHaveBeenCalledExactlyOnceWith(
    a,
    undefined,
    expect.any(AbortSignal),
  );
});

test("cancelling a transfer keeps the file missing and retries only on explicit action", async () => {
  const r = readerFixture(async () => false);
  let signal: AbortSignal | undefined;
  r.acquire.mockImplementationOnce(
    (_file, options) =>
      new Promise((resolve) => {
        signal = options.signal;
        options.onProgress?.({ writtenBytes: 25n, totalBytes: 100n });
        signal?.addEventListener(
          "abort",
          () => resolve({ status: "cancelled" }),
          { once: true },
        );
      }),
  );
  setup([pdf()], "en", true, r.connection);
  fireEvent.click(pdfTrigger());
  const cancel = await screen.findByRole("button", {
    name: /Cancel download of/,
  });
  expect(document.activeElement).toBe(cancel);
  expect(screen.getByRole("progressbar").getAttribute("value")).toBe("25");
  fireEvent.click(cancel);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(signal?.aborted).toBe(true);
  expect(r.acquire).toHaveBeenCalledTimes(1);
  expect(r.connection.openCachedPdf).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await screen.findByRole("document", { name: /Pages of/ });
  expect(r.acquire).toHaveBeenCalledTimes(2);
});

test("an Android viewer policy refusal leaves the cached document open", async () => {
  const r = readerFixture(async () => true);
  let refuse!: () => void;
  const openOriginalInViewer = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        refuse = () => reject({ kind: "mobile_download_disabled" });
      }),
  );
  setup([pdf()], "en", true, {
    ...r.connection,
    saveCachedAttachment: undefined,
    openOriginalInViewer,
  });
  fireEvent.click(pdfTrigger());
  const doc = await screen.findByRole("document", { name: /Pages of/ });
  const open = screen.getByRole("button", { name: "Open in another app" });
  fireEvent.click(open);
  expect(open.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(open);
  refuse();
  await screen.findByText(
    "The server does not allow opening this file in another app.",
  );
  expect(open.getAttribute("aria-disabled")).toBeNull();
  expect(openOriginalInViewer).toHaveBeenCalledExactlyOnceWith(
    pdf().id,
    a,
    expect.any(AbortSignal),
  );
  expect(doc.isConnected).toBe(true);
  expect(r.doc.close).not.toHaveBeenCalled();
});

test("a remounted timeline photo waits for its own URL after the old row releases it", async () => {
  const attachment = {
    fileIds: [a],
    files: [{ id: a, name: "sky.png", hasPreviewImage: true }],
  };
  const old = { url: "ummka-image://localhost/old", result: async () => null };
  const fresh = { ...old, url: "ummka-image://localhost/new" };
  let cached: typeof old | undefined = old;
  let registered!: (address: typeof old) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private callback: (entries: { isIntersecting: boolean }[]) => void,
      ) {}
      observe() {
        this.callback([{ isIntersecting: true }]);
      }
      disconnect() {}
      unobserve() {}
    },
  );
  try {
    const view = setup([message(attachment)], "en", true, {
      lifetime: new AbortController().signal,
      observeOriginal: vi.fn(),
      canReadImagePreviews: true,
      draftImageFormats: pictureFormats,
      canInferPublishedImagePreview: true,
      canReadPdf: true,
      openCachedPdf: vi.fn(),
      imageSources: {
        peek: () => cached,
        acquire: (_source, signal) => {
          signal.addEventListener(
            "abort",
            () => {
              cached = undefined;
            },
            { once: true },
          );
          return cached
            ? Promise.resolve(cached)
            : new Promise((resolve) => {
                registered = resolve;
              });
        },
      },
    });
    const row = () =>
      screen.getByRole("button", { name: /Open attachment sky.png/ });
    await waitFor(() => expect(row().querySelector("img")?.src).toBe(old.url));
    view.change([message(attachment, 1)]);
    const stale = row().querySelector("img");
    if (stale?.src === old.url) fireEvent.error(stale);
    await act(async () => registered(fresh));
    expect(row().querySelector("img")?.src).toBe(fresh.url);
    expect(within(row()).queryByRole("status")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([true, false])(
  "image attachments open the selected preview and release it on close (online %s)",
  async (online) => {
    const sources: NonNullable<
      Parameters<typeof useAttachmentWindow>[0]["connection"]["imageSources"]
    > = {
      peek: vi.fn((source) =>
        source.kind === "attachment"
          ? {
              url: "ummka-image://localhost/" + source.request.variant,
              result: async () => null,
            }
          : undefined,
      ),
      acquire: vi.fn(async (source) => {
        const address = sources.peek(source);
        if (!address) throw Error("Unexpected image target");
        return address;
      }),
    };
    setup(
      [
        message({
          fileIds: [a],
          files: [{ id: a, name: "sky.png", hasPreviewImage: true }],
        }),
      ],
      "en",
      online,
      {
        imageSources: sources,
        lifetime: new AbortController().signal,
        observeOriginal: vi.fn(),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        openCachedPdf: vi.fn(),
      },
    );
    const button = screen.getByRole("button", {
      name: /Open attachment sky.png/,
    });
    expect(button.style.getPropertyValue("--image-width")).toBe("310px");
    expect(
      parseFloat(button.style.getPropertyValue("--image-height-percent")),
    ).toBeCloseTo((100 * 156) / 310);
    expect(button.querySelector("img")?.src).toBe(
      "ummka-image://localhost/preview",
    );
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog", { name: "sky.png" });
    expect(dialog.querySelector("img")?.src).toBe(
      "ummka-image://localhost/preview",
    );
    const reads = vi.mocked(sources.acquire).mock.calls;
    const preview = [...reads]
      .reverse()
      .find(
        ([source]) =>
          source.kind === "attachment" && source.request.variant === "preview",
      );
    expect(preview?.[0]).toMatchObject({
      request: { fileId: a, access: online ? "obtain" : "cache" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(preview?.[1].aborted).toBe(true);
  },
);

function FilesPanel({
  connection,
  read,
  online = false,
}: {
  connection: Parameters<typeof useAttachmentWindow>[0]["connection"];
  read: React.ComponentProps<typeof ChannelFileCard>["read"];
  online?: boolean;
}) {
  const files = useAttachmentWindow(
    { connection, sessionIssue: vi.fn(), online },
    "files",
    "# General",
  );
  useWorkspaceBack(files.backOwner ?? false, null);
  return (
    <AttachmentWindow value={files}>
      <ChannelFileCard
        language="en"
        file={{ id: a, name: "sky.png", hasPreviewImage: true }}
        index={0}
        showMessage={() => {}}
        read={read}
      />
    </AttachmentWindow>
  );
}

function RefreshingFileList({
  rows,
  connection,
  pending,
}: {
  rows: PublishedFile[];
  connection: Parameters<typeof useAttachmentWindow>[0]["connection"];
  pending: React.ComponentProps<typeof ChannelFileCard>["read"];
}) {
  const window = useAttachmentWindow(
    { connection, online: true, sessionIssue: vi.fn() },
    "files",
    "# General",
  );
  return (
    <AttachmentWindow value={window}>
      {rows.map((file, index) => (
        <ChannelFileCard
          key={file.id}
          list={{ id: "list", files: rows }}
          index={index}
          language="en"
          file={file}
          read={file.id === b ? pending : async () => ({ file, postId: null })}
        />
      ))}
    </AttachmentWindow>
  );
}

test("removing the pending neighbor keeps the visible file open until its own row disappears", async () => {
  const first = { id: a, name: "First.md" };
  const next = { id: b, name: "Next.md" };
  const connection = {
    readPostFiles: vi.fn(),
    readMessageDocument: async () => "# Notes",
    observeOriginal: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
  };
  const pending = vi.fn((_signal: AbortSignal) => new Promise<never>(() => {}));
  const list = (rows: PublishedFile[]) => (
    <RefreshingFileList rows={rows} connection={connection} pending={pending} />
  );
  const view = render(list([first, next]));
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment First.md/ }),
  );
  const current = await screen.findByRole("dialog", { name: "First.md" });
  fireEvent.click(within(current).getByRole("button", { name: "Next file" }));
  await waitFor(() => expect(pending).toHaveBeenCalledTimes(1));
  view.rerender(list([first]));
  expect(pending.mock.calls[0][0].aborted).toBe(true);
  expect(screen.getByRole("dialog")).toBe(current);
  expect(
    within(current).queryByRole("button", { name: "Next file" }),
  ).toBeNull();
  view.rerender(list([]));
  expect(screen.queryByRole("dialog")).toBeNull();
});

async function loadPreparedImage() {
  const img = await waitFor(() => {
    const pending = document.querySelector(
      "dialog:not([open]) .file-image-preview img",
    );
    expect(pending).toBeTruthy();
    return pending as HTMLImageElement;
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.load(img);
}

test.each([
  "initial",
  "before grant",
  "after grant",
  "second denial",
  "error before notice",
  "before initial reply",
] as const)(
  "Files keeps its pending preview through recovery (%s)",
  pendingPreviewRecovery,
);

async function pendingPreviewRecovery(
  when:
    | "initial"
    | "before grant"
    | "after grant"
    | "error before notice"
    | "second denial"
    | "before initial reply",
) {
  const file = { id: a, name: "sky.png", hasPreviewImage: true };
  const address = {
    url: "ummka-image://localhost/fresh-preview",
    result: async () => ({ status: 403, picture: null, withdrawn: true }),
  };
  const thumbnail = {
    ...address,
    url: "ummka-image://localhost/recovered-thumbnail",
  };
  const initiallyDenied = when === "initial" || when === "second denial";
  let snapshot:
    | { revision: number; recovery: number; denied: boolean }
    | undefined =
    when === "before initial reply"
      ? undefined
      : {
          revision: initiallyDenied ? 2 : 0,
          recovery: 0,
          denied: initiallyDenied,
        };
  const listeners = new Set<() => void>();
  let announce!: () => void;
  const grant = new Promise<void>((done) => {
    announce = done;
  });
  let first: AbortSignal | undefined;
  const previewAccess: string[] = [];
  const imageSources = {
    fileAccess: () => ({
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    }),
    peek: (
      target: import("../mattermost/account-image-sources.ts").ImageTarget,
    ) =>
      target.kind === "attachment" && target.request.variant === "thumbnail"
        ? address
        : undefined,
    acquire: async (
      target: import("../mattermost/account-image-sources.ts").ImageTarget,
      signal: AbortSignal,
    ) => {
      if (target.kind === "attachment" && target.request.variant === "preview")
        previewAccess.push(target.request.access);
      if (
        target.kind === "attachment" &&
        target.request.variant === "preview" &&
        !first
      ) {
        first = signal;
        await grant;
      }
      return target.kind === "attachment" && target.request.access === "cache"
        ? thumbnail
        : address;
    },
  };
  render(
    <FilesPanel
      online
      connection={{
        lifetime: new AbortController().signal,
        readPostFiles: vi.fn(),
        observeOriginal: vi.fn(),
        canReadImagePreviews: true,
        canInferPublishedImagePreview: true,
        draftImageFormats: pictureFormats,
        canReadPdf: true,
        openCachedPdf: vi.fn(),
        imageSources,
      }}
      read={vi.fn().mockResolvedValue({ file, postId: b })}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
  const publish = async (denied: boolean) => {
    await act(async () => {
      snapshot = {
        revision: (snapshot?.revision ?? 0) + 2,
        recovery: denied
          ? (snapshot?.recovery ?? 0)
          : (snapshot?.revision ?? 0) + 2,
        denied,
      };
      for (const listener of listeners) listener();
    });
  };
  if (when === "before initial reply") {
    await waitFor(() => expect(listeners.size).toBeGreaterThan(1));
    expect(previewAccess).toEqual([]);
    await publish(false);
  }
  await waitFor(() => expect(first?.aborted).toBe(false));
  if (when === "before grant") await publish(true);
  await act(async () => {
    announce();
    await grant;
  });
  const granted = document.querySelector(
    "dialog .file-image-preview img",
  ) as HTMLImageElement;
  expect(granted).toBeTruthy();
  if (when === "error before notice") {
    await act(async () => fireEvent.error(granted));
    expect(first?.aborted).toBe(false);
    await publish(true);
  } else if (when === "after grant") {
    expect(granted.hidden).toBe(false);
    await publish(true);
  } else if (when === "second denial") {
    expect(granted.hidden).toBe(true);
    await publish(true);
  }
  if (when !== "before initial reply") {
    expect(granted.isConnected).toBe(true);
    expect(granted.hidden).toBe(true);
    if (when === "after grant" || when === "second denial")
      fireEvent.error(granted);
    else fireEvent.load(granted);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(first?.aborted).toBe(false);
    await publish(false);
  }
  await loadPreparedImage();
  const dialog = screen.getByRole("dialog", { name: "sky.png" });
  expect(dialog.querySelector("img")?.src).toBe(thumbnail.url);
  const mounted =
    when === "before initial reply" ? ["cache"] : ["obtain", "cache"];
  expect(previewAccess).toEqual(mounted);
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
  await loadPreparedImage();
  expect(screen.getByRole("dialog").querySelector("img")?.src).toBe(
    address.url,
  );
  expect(previewAccess).toEqual([...mounted, "obtain"]);
  if (when === "second denial") {
    const open = screen.getByRole("dialog");
    await publish(true);
    fireEvent.click(within(open).getByRole("button", { name: "Try again" }));
    const retry = await waitFor(() => {
      const current = open.querySelector(".file-image-preview img");
      if (!current) throw new Error("Missing open gallery retry");
      return current;
    });
    await publish(true);
    await act(async () => fireEvent.error(retry));
    expect(
      within(open).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
    await publish(false);
    await waitFor(() =>
      expect(open.querySelector("img")?.src).toBe(thumbnail.url),
    );
  }
}

test("the Files photo opening deadline offers a fresh retry after a stale load", async () => {
  const life = new AbortController().signal;
  const address = {
    url: "ummka-image://localhost/deadline-photo",
    result: async () => ({ status: 410, picture: null }),
  };
  let snapshot = { revision: 0, denied: false, recovery: 0 };
  const listeners = new Set<() => void>();
  const file = { id: a, name: "sky.png", hasPreviewImage: true };
  render(
    <FilesPanel
      online
      read={async () => ({ file, postId: b })}
      connection={{
        lifetime: life,
        readPostFiles: vi.fn(),
        observeOriginal: vi.fn(),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        openCachedPdf: vi.fn(),
        imageSources: {
          peek: () => address,
          acquire: async () => address,
          fileAccess: () => ({
            getSnapshot: () => snapshot,
            subscribe: (listener) => {
              listeners.add(listener);
              return () => {
                listeners.delete(listener);
              };
            },
          }),
        },
      }}
    />,
  );
  vi.useFakeTimers();
  try {
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: /Open attachment sky.png/ }),
      ),
    );
    const photo = document.querySelector("dialog .file-image-preview img");
    if (!photo) throw new Error("Missing pending photo");
    await act(async () => {
      snapshot = { revision: 2, denied: true, recovery: 0 };
      for (const listener of listeners) listener();
    });
    fireEvent.load(photo);
    await act(() => vi.advanceTimersByTimeAsync(29_999));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Try again" })),
    );
    await act(() => vi.advanceTimersByTimeAsync(1));
    const retry = document.querySelector(
      "dialog .file-image-preview img[hidden]",
    );
    if (!retry) throw new Error("Missing fresh photo attempt");
    await act(async () => fireEvent.error(retry));
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("a pending channel photo remains hidden in the timeline layout", async () => {
  const url = {
    url: "ummka-image://localhost/picture",
    result: async () => ({ status: 403, picture: null }),
  };
  let snapshot = { revision: 0, denied: false, recovery: 0 };
  const listeners = new Set<() => void>();
  const styles = ["published-attachments.css", "media-viewer.css"].map((name) =>
    readFileSync(new URL(name, import.meta.url), "utf8"),
  );
  render(<style>{styles.join("\n")}</style>);
  setup(
    [
      message({
        files: [
          {
            id: a,
            name: "sky.png",
            mimeType: "image/png",
            hasPreviewImage: true,
          },
        ],
      }),
    ],
    "en",
    true,
    {
      lifetime: new AbortController().signal,
      observeOriginal: vi.fn(),
      canReadImagePreviews: true,
      draftImageFormats: pictureFormats,
      canInferPublishedImagePreview: true,
      canReadPdf: true,
      openCachedPdf: vi.fn(),
      imageSources: {
        peek: () => url,
        acquire: async () => url,
        fileAccess: () => ({
          getSnapshot: () => snapshot,
          subscribe: (listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
        }),
      },
    },
  );
  const button = screen.getByRole("button", {
    name: /Open attachment sky.png/,
  });
  const img = await waitFor(() => {
    const photo = button.querySelector("img");
    if (!photo) throw new Error("Missing photo");
    return photo;
  });
  expect(getComputedStyle(img).display).toBe("block");
  await act(async () => {
    snapshot = { revision: 2, denied: true, recovery: 0 };
    for (const listener of listeners) listener();
  });
  fireEvent.load(img);
  expect(img.hidden).toBe(true);
  expect(getComputedStyle(img).display).toBe("none");
  fireEvent.click(button);
  const gallery = await screen.findByRole("dialog", { name: "sky.png" });
  for (const revision of [4, 6]) {
    const preview = await waitFor(() => {
      const current = gallery.querySelector(".file-image-preview img");
      if (!current) throw new Error("Missing timeline preview");
      return current;
    });
    await act(async () => {
      snapshot = { revision, recovery: 0, denied: true };
      for (const listener of listeners) listener();
    });
    fireEvent.error(preview);
    const retry = within(gallery).getByRole("button", { name: "Try again" });
    if (revision === 4) fireEvent.click(retry);
  }
});

test("opening an offline image in channel Files reads the cached preview", async () => {
  const address = {
    url: "ummka-image://localhost/picture",
    result: async () => null,
  };
  const imageSources = {
    peek: vi.fn(() => address),
    acquire: vi.fn(async () => address),
  };
  const read = vi.fn();
  render(
    <FilesPanel
      connection={{
        lifetime: new AbortController().signal,
        readPostFiles: vi.fn(),
        observeOriginal: vi.fn(),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        openCachedPdf: vi.fn(),
        imageSources,
      }}
      read={read}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
  await loadPreparedImage();
  expect(
    screen.getByRole("dialog", { name: "sky.png" }).querySelector("img")?.src,
  ).toBe(address.url);
  expect(imageSources.acquire).toHaveBeenCalledWith(
    expect.objectContaining({
      request: expect.objectContaining({ access: "cache", variant: "preview" }),
    }),
    expect.any(AbortSignal),
  );
  expect(read).not.toHaveBeenCalled();
});

test("a file list stays usable until both the signed read and document contents arrive", async () => {
  const file = { id: a, name: "notes.md", extension: "md" };
  let releaseDetails!: (value: { file: typeof file; postId: string }) => void;
  let releaseText!: (text: string) => void;
  const read = vi.fn(
    () =>
      new Promise<{ file: typeof file; postId: string }>((resolve) => {
        releaseDetails = resolve;
      }),
  );
  const readMessageDocument = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        releaseText = resolve;
      }),
  );
  const fixture = render(
    <FilesPanel
      online
      read={read}
      connection={{
        readPostFiles: vi.fn(),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        openCachedPdf: vi.fn(),
        observeOriginal: vi.fn(),
        readMessageDocument,
      }}
    />,
  );
  const row = screen.getByRole("button", { name: /Open attachment/ });
  row.focus();
  fireEvent.click(row);
  expect(read).toHaveBeenCalledOnce();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(row);
  await act(async () => releaseDetails({ file, postId: b }));
  expect(readMessageDocument).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
  expect(document.activeElement).toBe(row);
  await act(async () => releaseText("Ready to read"));
  expect(
    within(screen.getByRole("dialog")).getByText("Ready to read"),
  ).toBeTruthy();
  fixture.unmount();
});

test("a failed document read offers retry at the file and only opens after the retry succeeds", async () => {
  const file = { id: a, name: "notes.md", extension: "md" };
  const readMessageDocument = vi
    .fn()
    .mockRejectedValueOnce(Error("read interrupted"))
    .mockResolvedValueOnce("Second read");
  render(
    <FilesPanel
      online
      read={async () => ({ file, postId: b })}
      connection={{
        readPostFiles: vi.fn(),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        openCachedPdf: vi.fn(),
        observeOriginal: vi.fn(),
        readMessageDocument,
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Open attachment/ }));
  const message = await screen.findByRole("alert");
  const status = message.closest<HTMLElement>("[data-file-open-error]");
  if (!status) throw Error("Missing file error row");
  expect(status.textContent).toContain("Couldn’t load the preview.");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(within(status).getByRole("button", { name: "Try again" }));
  expect(
    await within(await screen.findByRole("dialog")).findByText("Second read"),
  ).toBeTruthy();
  expect(readMessageDocument).toHaveBeenCalledTimes(2);
});

test.each(["Escape", "Close"])(
  "a damaged PDF keeps its native save action and restores focus after %s",
  async (action) => {
    const file = { id: a, name: "guide.pdf", extension: "pdf" };
    const r = readerFixture(async () => true);
    r.connection.openCachedPdf.mockRejectedValue(new CachedPdfError("invalid"));
    render(
      <FilesPanel
        online
        read={async () => ({ file, postId: b })}
        connection={{ ...r.connection, readPostFiles: vi.fn() }}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Open attachment/ });
    fireEvent.click(trigger);
    const message = await screen.findByRole("alert");
    const status = message.closest<HTMLElement>("[data-file-open-error]");
    if (!status) throw Error("Missing file error row");
    expect(status.textContent).toContain("The file is damaged");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(within(status).getByRole("button", { name: "Save file…" }));
    expect(r.connection.saveCachedAttachment).toHaveBeenCalledOnce();
    const close = within(status).getByRole("button", { name: "Close" });
    close.focus();
    if (action === "Escape") fireEvent.keyDown(window, { key: "Escape" });
    else fireEvent.click(close);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  },
);

test("Back cancels the last reader's pending PDF download from a file list", async () => {
  const r = readerFixture(async () => false);
  r.acquire.mockImplementationOnce(
    (_id, { signal }) =>
      new Promise((resolve) => {
        signal?.addEventListener(
          "abort",
          () => resolve({ status: "cancelled" }),
          { once: true },
        );
      }),
  );
  const file = { id: a, name: "guide.pdf", extension: "pdf" };
  render(
    <FilesPanel
      online
      read={async () => ({ file, postId: b })}
      connection={{ ...r.connection, readPostFiles: vi.fn() }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Open attachment/ }));
  await waitFor(() => expect(r.acquire).toHaveBeenCalledOnce());
  expect(screen.queryByRole("dialog")).toBeNull();
  const signal = r.acquire.mock.calls[0][1].signal;
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(signal?.aborted).toBe(true));
});

test("a PDF cache miss while offline keeps its download action on reconnect", async () => {
  let finishCheck!: (cached: boolean) => void;
  const r = readerFixture(
    () =>
      new Promise((resolve) => {
        finishCheck = resolve;
      }),
  );
  const file = { id: a, name: "guide.pdf", extension: "pdf" };
  const connection = { ...r.connection, readPostFiles: vi.fn() };
  const read = vi.fn(async () => ({ file, postId: b }));
  const view = (online: boolean) => (
    <FilesPanel online={online} read={read} connection={connection} />
  );
  const ui = render(view(true));
  fireEvent.click(screen.getByRole("button", { name: /Open attachment/ }));
  await waitFor(() => expect(finishCheck).toBeTypeOf("function"));
  ui.rerender(view(false));
  await act(async () => finishCheck(false));
  await screen.findByText("Reconnect to get the file.");
  ui.rerender(view(true));
  const obtain = await screen.findByRole("button", { name: "Get file" });
  await waitFor(() => expect(obtain.getAttribute("aria-disabled")).toBeNull());
  expect(r.acquire).not.toHaveBeenCalled();
  fireEvent.click(obtain);
  await waitFor(() => expect(r.acquire).toHaveBeenCalledOnce());
});

test("a compact image tile shows its icon until decoded and after an image failure", async () => {
  const r = readerFixture(async () => false);
  const address = {
    url: "ummka-image://localhost/tile",
    result: async () => null,
  };
  render(
    <FilesPanel
      online
      read={vi.fn()}
      connection={{
        ...r.connection,
        readPostFiles: vi.fn(),
        lifetime: new AbortController().signal,
        imageSources: { peek: () => address, acquire: async () => address },
      }}
    />,
  );
  const button = screen.getByRole("button", { name: /Open attachment/ });
  const thumbnail = button.querySelector("[data-tile]");
  expect(thumbnail?.querySelector("svg")).toBeTruthy();
  const img = await waitFor(() => {
    const image = thumbnail?.querySelector("img");
    if (!image) throw Error("Image has not mounted");
    return image;
  });
  fireEvent.load(img);
  expect(thumbnail?.querySelector("svg")).toBeNull();
  fireEvent.error(img);
  expect(thumbnail?.querySelector("svg")).toBeTruthy();
});

test("an open Files preview stays cache-only on reconnect until its access is confirmed", async () => {
  let denied!: (error: Error) => void;
  const read = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        denied = reject;
      }),
  );
  const address = {
    url: "ummka-image://localhost/picture",
    result: async () => null,
  };
  const connection = {
    lifetime: new AbortController().signal,
    readPostFiles: vi.fn(),
    observeOriginal: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
    imageSources: {
      peek: vi.fn(() => address),
      acquire: vi.fn(async () => address),
    },
  };
  const { rerender } = render(
    <FilesPanel connection={connection} read={read} />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
  await loadPreparedImage();
  const dialog = screen.getByRole("dialog", { name: "sky.png" });
  const preview = dialog.querySelector("img");
  expect(preview).toBeTruthy();
  rerender(<FilesPanel connection={connection} read={read} online />);
  expect(read).toHaveBeenCalledOnce();
  expect(dialog.querySelector("img")).toBe(preview);
  expect(connection.imageSources.acquire).not.toHaveBeenCalledWith(
    expect.objectContaining({
      request: expect.objectContaining({
        access: "obtain",
        variant: "preview",
      }),
    }),
    expect.any(AbortSignal),
  );
  await act(async () =>
    denied(new ResponseError(new Response(null, { status: 403 }), "Denied")),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("You don’t have access to this file.")).toBeTruthy();
  rerender(<FilesPanel connection={connection} read={read} />);
  rerender(<FilesPanel connection={connection} read={read} online />);
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a Files gallery opened online rechecks its signed descriptor after disconnect", async () => {
  const file = { id: a, name: "sky.png", hasPreviewImage: true };
  let deny!: (error: Error) => void;
  const read = vi
    .fn()
    .mockResolvedValueOnce({ file, postId: a })
    .mockImplementation(
      () =>
        new Promise((_, reject) => {
          deny = reject;
        }),
    );
  const address = {
    url: "ummka-image://localhost/cache",
    result: async () => null,
  };
  const onlineAddress = { ...address, url: "ummka-image://localhost/signed" };
  const connection = {
    lifetime: new AbortController().signal,
    readPostFiles: vi.fn(),
    observeOriginal: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
    imageSources: {
      peek: vi.fn((source) =>
        source.request?.access === "obtain" ? onlineAddress : address,
      ),
      acquire: vi.fn(async (source) =>
        source.request?.access === "obtain" ? onlineAddress : address,
      ),
    },
  };
  const fixture = (online: boolean) => (
    <FilesPanel connection={connection} read={read} online={online} />
  );
  const view = render(fixture(true));
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
  await loadPreparedImage();
  const dialog = await screen.findByRole("dialog", { name: "sky.png" });
  const image = within(dialog).getByAltText("");
  fireEvent.load(image);
  const jump = within(dialog).getByRole("button", { name: "Go to message" });
  expect(jump.dataset.tooltip).toBe("Go to message");
  jump.focus();
  view.rerender(fixture(false));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Close" }),
    ),
  );
  expect(dialog.querySelector("img:not([hidden])")).toBe(image);
  const candidate = dialog.querySelector("img[hidden]");
  if (!candidate) throw Error("Missing cache-only replacement");
  fireEvent.error(candidate);
  expect(dialog.querySelector("img:not([hidden])")).toBe(image);
  expect(within(dialog).queryByRole("status")).toBeNull();
  connection.imageSources.peek.mockClear();
  view.rerender(fixture(true));
  expect(read).toHaveBeenCalledTimes(2);
  expect(dialog.querySelector("img:not([hidden])")).toBe(image);
  expect(connection.imageSources.peek).not.toHaveBeenCalledWith(
    expect.objectContaining({
      request: expect.objectContaining({
        access: "obtain",
        variant: "preview",
      }),
    }),
  );
  await act(async () =>
    deny(new ResponseError(new Response(null, { status: 403 }), "Denied")),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("You don’t have access to this file.")).toBeTruthy();
});

test("Channel Files keeps an open signed document with a source post absent from local history", async () => {
  const file = { id: a, name: "guide.md", mimeType: "text/markdown" };
  const read = vi.fn().mockResolvedValue({ file, postId: b });
  const readMessageDocument = vi
    .fn()
    .mockResolvedValueOnce("# Manual")
    .mockRejectedValueOnce(Error("Access unavailable"));
  const connection = {
    readMessageDocument,
    readPostFiles: vi.fn(),
    observeOriginal: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
  };
  const fixture = (online: boolean) => (
    <FilesPanel online={online} connection={connection} read={read} />
  );
  const view = render(fixture(true));
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
  const h = await screen.findByRole("heading", { name: "Manual" });
  const reader = screen.getByRole("region", { name: "File contents" });
  reader.scrollTop = 111;
  view.rerender(fixture(false));
  expect(screen.queryByRole("heading", { name: "Manual" })).toBe(h);
  expect(readMessageDocument).toHaveBeenCalledTimes(1);
  expect(reader.scrollTop).toBe(111);
  view.rerender(fixture(true));
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  expect(readMessageDocument).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "Manual" })).toBe(h);
  expect(reader.scrollTop).toBe(111);
  expect(readMessageDocument).toHaveBeenLastCalledWith(
    b,
    a,
    true,
    expect.any(AbortSignal),
    undefined,
  );
});

test("Channel Files checks the signed descriptor before reusing a locally authorized cached document", async () => {
  const file = { id: a, name: "guide.md", mimeType: "text/markdown" };
  let deny!: (error: Error) => void;
  const read = vi
    .fn()
    .mockResolvedValueOnce({ file, postId: b })
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          deny = reject;
        }),
    );
  const readMessageDocument = vi.fn().mockResolvedValue("# Cached manual");
  const connection = {
    readMessageDocument,
    readPostFiles: vi.fn(),
    observeOriginal: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
  };
  const fixture = (online: boolean) => (
    <FilesPanel online={online} connection={connection} read={read} />
  );
  const view = render(fixture(true));
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
  const heading = await screen.findByRole("heading", { name: "Cached manual" });
  const reader = screen.getByRole("region", { name: "File contents" });
  reader.scrollTop = 111;
  view.rerender(fixture(false));
  view.rerender(fixture(true));
  expect(read).toHaveBeenCalledTimes(2);
  expect(readMessageDocument).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "Cached manual" })).toBe(heading);
  expect(reader.scrollTop).toBe(111);
  await act(async () =>
    deny(new ResponseError(new Response(null, { status: 403 }), "Denied")),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("You don’t have access to this file.")).toBeTruthy();
  expect(readMessageDocument).toHaveBeenCalledTimes(1);
});

test("retrying a failed signed read keeps the same gallery open", async () => {
  const file = { id: a, name: "sky.png", hasPreviewImage: true };
  const read = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("disconnected"))
    .mockResolvedValue({ file, postId: null });
  const image = {
    url: "ummka-image://localhost/cache",
    result: async () => null,
  };
  const connection = {
    lifetime: new AbortController().signal,
    readPostFiles: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
    observeOriginal: vi.fn(),
    imageSources: { peek: () => image, acquire: async () => image },
  };
  const view = render(<FilesPanel connection={connection} read={read} />);
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
  await loadPreparedImage();
  const gallery = screen.getByRole("dialog");
  view.rerender(<FilesPanel connection={connection} read={read} online />);
  const retry = await within(gallery).findByRole("button", {
    name: "Try again",
  });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() =>
    expect(
      within(gallery).queryByRole("button", { name: "Try again" }),
    ).toBeNull(),
  );
  expect(document.activeElement).toBe(
    within(gallery).getByRole("button", { name: "Close" }),
  );
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("dialog")).toBe(gallery);
});
test.each([true, false])(
  "a failed attachment preview reports its status (online %s)",
  (online) => {
    const address = {
      url: "ummka-image://localhost/picture",
      result: async () => null,
    };
    const imageSources = {
      peek: vi.fn(() => address),
      acquire: vi.fn(async () => address),
    };
    setup(
      [
        message({
          fileIds: [a],
          files: [{ id: a, name: "sky.png", hasPreviewImage: true }],
        }),
      ],
      "en",
      online,
      {
        imageSources,
        lifetime: new AbortController().signal,
        observeOriginal: vi.fn(),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        openCachedPdf: vi.fn(),
      },
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Open attachment sky.png/ }),
    );
    const dialog = within(screen.getByRole("dialog", { name: "sky.png" }));
    const image = dialog.getByAltText("");
    fireEvent.error(image);
    expect(dialog.getByRole("status").textContent).toBe(
      online
        ? "Couldn’t load the preview."
        : "The preview isn’t saved on this device.",
    );
    const retry = dialog.queryByRole("button", { name: "Try again" });
    if (online && retry) {
      fireEvent.click(retry);
      expect(dialog.getByAltText("")).toBeTruthy();
    } else expect(retry).toBeNull();
    expect(dialog.getByRole("heading", { name: "sky.png" })).toBeTruthy();
  },
);

test("the image stage dismisses only on the click completing a background tap", () => {
  const close = vi.fn();
  const view = render(
    <ImageStage close={close} language="en">
      <img src="/photo.png" alt="Mountains" />
    </ImageStage>,
  );
  const image = view.getByRole("img");
  const stage = image.parentElement;
  if (!stage) throw Error("Missing image stage");
  stage.setPointerCapture = vi.fn();
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(
    new DOMRect(50, 50, 100, 100),
  );
  const pointer = { pointerId: 1, button: 0, clientX: 20, clientY: 20 };
  const click = { ...pointer, detail: 1 };
  fireEvent.click(stage, click);
  fireEvent.pointerDown(stage, pointer);
  fireEvent.pointerCancel(stage, pointer);
  fireEvent.click(stage, click);
  fireEvent.pointerDown(stage, { ...pointer, clientX: 60, clientY: 60 });
  fireEvent.pointerUp(stage, { ...pointer, clientX: 60, clientY: 60 });
  fireEvent.click(stage, { ...click, clientX: 60, clientY: 60 });
  fireEvent.pointerDown(stage, pointer);
  fireEvent.pointerUp(stage, pointer);
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(stage, click);
  fireEvent.click(stage, click);
  expect(close).toHaveBeenCalledTimes(1);
});

test("reconnect keeps the offline image until the authorized exact preview arrives", async ({
  onTestFinished,
}) => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private callback: (entries: { isIntersecting: boolean }[]) => void,
      ) {}
      observe() {
        this.callback([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const file = { id: a, name: "sky.png", hasPreviewImage: true };
  const read = vi.fn(async () => ({ file, postId: null }));
  const address = {
    url: "ummka-image://localhost/cache",
    result: async () => null,
  };
  const larger = { ...address, url: "ummka-image://localhost/full" };
  let release!: () => void;
  const full = new Promise<typeof larger>((resolve) => {
    release = () => resolve(larger);
  });
  const imageSources = {
    peek: vi.fn((source) =>
      source.request?.access === "obtain" ? undefined : address,
    ),
    acquire: vi.fn(async (source) =>
      source.request?.access === "obtain" ? full : address,
    ),
  };
  const connection = {
    lifetime: new AbortController().signal,
    readPostFiles: vi.fn(),
    observeOriginal: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
    imageSources,
  };
  const { rerender } = render(
    <FilesPanel connection={connection} read={read} />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
  await loadPreparedImage();
  const dialog = within(screen.getByRole("dialog", { name: "sky.png" }));
  const image = dialog.getByAltText("");
  fireEvent.load(image);
  const stage = image.closest<HTMLElement>(".media-stage");
  if (!stage) throw Error("Missing image stage");
  stage.setPointerCapture = vi.fn();
  const tap = () => {
    fireEvent.pointerDown(stage, {
      pointerId: 1,
      button: 0,
      clientX: 0,
      clientY: 0,
    });
    fireEvent.pointerUp(stage, {
      pointerId: 1,
      button: 0,
      clientX: 0,
      clientY: 0,
    });
  };
  tap();
  tap();
  expect(image.style.transform).toContain("scale(2)");
  await act(async () =>
    rerender(<FilesPanel connection={connection} read={read} online />),
  );
  expect(read).toHaveBeenCalledOnce();
  expect(dialog.getByAltText("")).toBe(image);
  expect(image.getAttribute("src")).toBe(address.url);
  expect(imageSources.acquire).toHaveBeenCalledWith(
    expect.objectContaining({
      request: expect.objectContaining({
        access: "obtain",
        variant: "preview",
      }),
    }),
    expect.any(AbortSignal),
  );
  await act(async () => release());
  const candidate = dialog
    .getAllByAltText("")
    .find((element) => element !== image);
  expect(candidate?.getAttribute("src")).toBe(larger.url);
  expect(candidate?.hasAttribute("hidden")).toBe(true);
  expect(image.isConnected && !image.hasAttribute("hidden")).toBe(true);
  if (!candidate) throw Error("Missing replacement image");
  fireEvent.load(candidate);
  expect(dialog.getByAltText("")).toBe(candidate);
  expect(candidate.hasAttribute("hidden")).toBe(false);
  await waitFor(() => expect(candidate.style.transform).toContain("scale(2)"));
});

type FilePanelProps = React.ComponentProps<typeof ChannelFilesPanel>;

function ChannelFileListing({
  connection,
  account,
  online,
}: {
  connection: Parameters<typeof useAttachmentWindow>[0]["connection"];
  account: FilePanelProps["account"];
  online: boolean;
}) {
  const files = useAttachmentWindow(
    { connection, sessionIssue: vi.fn(), online },
    "files",
    "# General",
  );
  return (
    <AttachmentWindow value={files}>
      <ChannelFilesPanel
        account={account}
        teamId={"t".repeat(26)}
        channelId={room}
        name="General"
        language="en"
        online={online}
        hidden={false}
        back={vi.fn()}
        close={vi.fn()}
        channelDenied={vi.fn()}
        sessionIssue={vi.fn()}
        showMessage={vi.fn()}
      />
    </AttachmentWindow>
  );
}

test("Channel Files rechecks signed PDF access on reconnect and closes the cached native document on denial", async () => {
  const file = { id: a, name: "Guide.pdf", extension: "pdf" };
  const page = {
    items: [{ ...file, channelId: room, postId: b }],
    isEnd: true,
    firstInaccessibleFileTime: 0,
  } as Awaited<ReturnType<FilePanelProps["account"]["readFileSearchPage"]>>;
  let deny!: (error: Error) => void;
  const account = {
    readFileSearchPage: vi.fn().mockResolvedValue(page),
    readChannelIdentity: vi.fn(),
    readChannelFile: vi
      .fn()
      .mockResolvedValueOnce({ file, postId: b })
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            deny = reject;
          }),
      ),
  };
  const r = readerFixture(async () => true);
  Object.assign(r.doc, pdfViewportFixture());
  const connection = { ...r.connection, readPostFiles: vi.fn() };
  const fixture = (online: boolean) => (
    <ChannelFileListing
      connection={connection}
      account={account}
      online={online}
    />
  );
  const view = render(fixture(true));
  fireEvent.click(
    await screen.findByRole("button", { name: /Open attachment Guide.pdf/ }),
  );
  const pages = await screen.findByRole("document", { name: /Pages of/ });
  view.rerender(fixture(false));
  expect(screen.getByRole("document")).toBe(pages);
  view.rerender(fixture(true));
  expect(account.readChannelFile).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("document")).toBe(pages);
  expect(r.connection.openCachedPdf).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Save file…" })).toBeNull();
  await act(async () =>
    deny(new ResponseError(new Response(null, { status: 403 }), "Denied")),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("You don’t have access to this file.")).toBeTruthy();
  expect(r.doc.close).toHaveBeenCalledTimes(1);
});

test.each([
  { name: "flagged", details: { hasPreviewImage: true }, originals: true },
  {
    name: "upload session",
    details: { width: 48, height: 32 },
    originals: false,
  },
])(
  "channel Files keeps the $name photo cached and rechecks access on reconnect",
  async ({ details, originals }) => {
    const file = { id: a, name: "sky.png", ...details };
    const page = {
      items: [{ ...file, channelId: room, postId: a }],
      isEnd: true,
      firstInaccessibleFileTime: 0,
    };
    const knownPage = page as Awaited<
      ReturnType<FilePanelProps["account"]["readFileSearchPage"]>
    >;
    const account = {
      readFileSearchPage: vi.fn(async () => knownPage),
      readChannelIdentity: vi.fn(),
      readChannelFile: vi.fn(async () => ({ file, postId: a })),
    };
    const address = {
      url: "ummka-image://localhost/cache",
      result: async () => null,
    };
    const imageSources = {
      peek: vi.fn(() => address),
      acquire: vi.fn(async () => address),
    };
    const connection = {
      lifetime: new AbortController().signal,
      readPostFiles: vi.fn(),
      observeOriginal: vi.fn(),
      canReadImagePreviews: true,
      draftImageFormats: originals ? pictureFormats : [],
      canInferPublishedImagePreview: originals,
      canReadPdf: true,
      openCachedPdf: vi.fn(),
      imageSources,
    };
    const { rerender } = render(
      <ChannelFileListing connection={connection} account={account} online />,
    );
    const name = /Open attachment sky.png/;
    await screen.findByRole("button", { name });
    rerender(
      <ChannelFileListing
        connection={connection}
        account={account}
        online={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name }));
    await loadPreparedImage();
    expect(account.readChannelFile).not.toHaveBeenCalled();
    expect(imageSources.acquire).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          access: "cache",
          variant: "preview",
        }),
      }),
      expect.any(AbortSignal),
    );
    const dialog = screen.getByRole("dialog", { name: "sky.png" });
    const image = within(dialog).getByAltText("");
    fireEvent.load(image);
    await act(async () =>
      rerender(
        <ChannelFileListing connection={connection} account={account} online />,
      ),
    );
    expect(account.readFileSearchPage).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByAltText("")).toBe(image);
    rerender(
      <ChannelFileListing
        connection={connection}
        account={account}
        online={false}
      />,
    );
    expect(screen.getByRole("dialog", { name: "sky.png" })).toBe(dialog);
    account.readFileSearchPage.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 }), "Denied"),
    );
    await act(async () =>
      rerender(
        <ChannelFileListing connection={connection} account={account} online />,
      ),
    );
    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test("gallery navigation reaches a fifth image and returns focus to the tile that opened it", async () => {
  const files = [a, b, c, "d".repeat(26), "e".repeat(26)].map((id, i) => ({
    id,
    name: `photo-${i + 1}.png`,
    mimeType: "image/png",
  }));
  setup([message({ files })]);
  expect(
    screen.getAllByRole("button", { name: /Open attachment photo/ }),
  ).toHaveLength(4);
  const trigger = screen.getByRole("button", {
    name: "Open attachment photo-4.png",
  });
  expect(trigger.textContent).toContain("+1");
  fireEvent.click(trigger);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
  const last = screen.getByRole("dialog", { name: "photo-5.png" });
  expect(within(last).queryByRole("button", { name: "Next image" })).toBeNull();
  fireEvent.click(within(last).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("revoking download permission aborts the picker and a later grant waits for a new click", async () => {
  const save = vi.fn(
    (
      _post: string | null,
      _file: string,
      _name: string,
      _online: boolean,
      _signal?: AbortSignal,
    ) => new Promise<never>(() => {}),
  );
  const connection = {
    readPostFiles: vi.fn(),
    observeOriginal: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
    saveMessageFile: save,
  };
  const read = async () => ({
    postId: null,
    file: { id: a, name: "backup.zip", extension: "zip" },
  });
  const panel = (allowed: boolean) => (
    <MediaDownloads value={allowed}>
      <FilesPanel connection={connection} read={read} online />
    </MediaDownloads>
  );
  const view = render(panel(true));
  fireEvent.click(screen.getByRole("button", { name: /Open attachment/ }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  view.rerender(panel(false));
  expect(save.mock.calls[0][4]?.aborted).toBe(true);
  expect(screen.getByText("Downloads are disabled by the server")).toBeTruthy();
  view.rerender(panel(true));
  expect(save).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
});

test("retrying a failed save returns keyboard focus to the file while the picker opens", async () => {
  const file = { id: a, name: "bundle.zip", size: 9 };
  const save = vi
    .fn()
    .mockRejectedValueOnce(Error("picker failed"))
    .mockImplementationOnce(() => new Promise(() => {}));
  render(
    <FilesPanel
      online
      read={async () => ({ file, postId: null })}
      connection={{
        readPostFiles: vi.fn(),
        saveMessageFile: save,
        observeOriginal: vi.fn(),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        openCachedPdf: vi.fn(),
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
  const retry = await screen.findByRole("button", { name: "Try again" });

  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /Open attachment sky.png/ }),
  );
});

test("reports disabled downloads inline for an ordinary file", async () => {
  const post = message({
    files: [{ id: a, name: "index.html", mimeType: "text/html", size: 12 }],
  });
  const save = vi.fn();
  setup(
    [post],
    "en",
    true,
    {
      saveMessageFile: save,
      observeOriginal: vi.fn(),
      openCachedPdf: vi.fn(),
      canReadImagePreviews: true,
      draftImageFormats: pictureFormats,
      canInferPublishedImagePreview: true,
      canReadPdf: true,
    },
    undefined,
    false,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Open attachment index.html/ }),
  );
  expect(
    await screen.findByText("Downloads are disabled by the server"),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /Download index.html/ }),
  ).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

test("a plain file tile and its download button both save exactly one original", async () => {
  let finish!: (value: string) => void;
  const save = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue("saved");
  const post = message({
    files: [{ id: a, name: "index.html", mimeType: "text/html", size: 12 }],
  });
  setup([post], "en", true, {
    saveMessageFile: save,
    observeOriginal: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
  });
  const actions = screen.getAllByRole("button", {
    name: /Download index.html/,
  });
  expect(actions).toHaveLength(2);
  fireEvent.click(actions[0]);
  fireEvent.click(actions[1]);
  expect(save).toHaveBeenCalledTimes(1);
  expect(
    actions.every((button) => (button as HTMLButtonElement).disabled),
  ).toBe(true);
  await act(async () => finish("saved"));
  await act(async () => fireEvent.click(actions[1]));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(save.mock.calls).toEqual([
    [post.id, a, "index.html", true, expect.any(AbortSignal), undefined],
    [post.id, a, "index.html", true, expect.any(AbortSignal), undefined],
  ]);
});

test("an addressed fifth photo is visible and marked inside the four-item grid", () => {
  const ids = [a, b, c, "d".repeat(26), "e".repeat(26)];
  setup(
    [
      message({
        files: ids.map((id, i) => ({
          id,
          name: "photo-" + i + ".png",
          mimeType: "image/png",
        })),
      }),
    ],
    "en",
    true,
    undefined,
    ids[4],
  );
  const match = screen.getByRole("button", {
    name: "Open attachment photo-4.png",
  });
  expect(match.hasAttribute("data-navigation-file")).toBe(true);
  fireEvent.click(match);
  expect(screen.getByRole("dialog", { name: "photo-4.png" })).toBeTruthy();
});

test("resolving a bare attachment ID offers download and closing the viewer cancels it", async () => {
  const any = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Reflect.deleteProperty(AbortSignal, "any");
  try {
    installAbortSignalMethods();
    const save = vi
      .fn()
      .mockImplementation(
        (_post, _file, _name, _online, signal: AbortSignal) =>
          new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          ),
      );
    const post = message({ fileIds: [a] });
    const fixture = setup([post], "en", true, {
      observeOriginal: vi.fn(),
      canReadImagePreviews: true,
      draftImageFormats: pictureFormats,
      canInferPublishedImagePreview: true,
      canReadPdf: true,
      openCachedPdf: vi.fn(),
      saveMessageFile: save,
    });
    fixture.readPostFiles.mockResolvedValue([
      { id: a, name: "notes.txt", mimeType: "text/plain", size: 5 },
    ]);
    fireEvent.click(screen.getByRole("button", { name: /Open attachment/ }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const signal = save.mock.calls[0][4] as AbortSignal;
    expect(signal.aborted).toBe(false);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Close" })),
    );
    expect(signal.aborted).toBe(true);
  } finally {
    if (any) Object.defineProperty(AbortSignal, "any", any);
    else Reflect.deleteProperty(AbortSignal, "any");
  }
});

test.skipIf(import.meta.env.UMMKA_PLATFORM !== "linux")(
  "Linux opens a PDF resolved from a bare file ID and uses Ctrl for zoom",
  async () => {
    const post = message({ fileIds: [a] });
    const reader = readerFixture(async () => true);
    Object.assign(reader.doc, pdfViewportFixture());
    const fixture = setup([post], "en", true, {
      ...reader.connection,
      canReadImagePreviews: false,
      draftImageFormats: [],
      canInferPublishedImagePreview: false,
    });
    fixture.readPostFiles.mockResolvedValue([
      { id: a, name: "Guide.pdf", mimeType: "application/pdf", size: 19 },
    ]);
    const card = screen.getByRole("button", { name: /Open attachment/ });
    fireEvent.click(card);
    const pages = await screen.findByRole("document", { name: /Guide.pdf/ });
    const pageText = await within(pages).findByText("Sample");
    expect(pageText.tagName).toBe("P");
    expect(reader.connection.openCachedPdf).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(pages, { key: "=", metaKey: true });
    expect(
      screen.getByRole("button", { name: "Zoom 100 %, Fit to width" }),
    ).toBeTruthy();
    fireEvent.keyDown(pages, { key: "=", ctrlKey: true });
    expect(
      screen.getByRole("button", { name: "Zoom 125 %, Fit to width" }),
    ).toBeTruthy();
    // A native View menu accelerator bypasses the keydown handler.
    const menuZoom = new CustomEvent("ummka-zoom", {
      cancelable: true,
      detail: "zoom-in",
    });
    act(() => {
      expect(document.dispatchEvent(menuZoom)).toBe(false);
    });
    expect(
      screen.getByRole("button", { name: "Zoom 150 %, Fit to width" }),
    ).toBeTruthy();
    fireEvent.keyDown(pages, { key: "-", ctrlKey: true });
    fireEvent.keyDown(pages, { key: "-", ctrlKey: true });
    expect(
      screen.getByRole("button", { name: "Zoom 100 %, Fit to width" }),
    ).toBeTruthy();
    fireEvent.keyDown(pages, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(card));
  },
);

test("a bare file ID resolved to Markdown opens the document from its tile", async () => {
  const post = message({ fileIds: [a] });
  const readMessageDocument = vi.fn().mockResolvedValue("# Resolved document");
  const fixture = setup([post], "en", true, {
    readMessageDocument,
    observeOriginal: vi.fn(),
    canReadImagePreviews: false,
    draftImageFormats: [],
    canInferPublishedImagePreview: false,
    canReadPdf: false,
    openCachedPdf: vi.fn(),
  });
  fixture.readPostFiles.mockResolvedValue([
    { id: a, name: "notes.md", mimeType: "text/markdown", size: 19 },
  ]);
  fireEvent.click(screen.getByRole("button", { name: /Open attachment/ }));
  expect(
    await screen.findByRole("heading", { name: "Resolved document" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
  expect(readMessageDocument).toHaveBeenCalledWith(
    post.id,
    a,
    true,
    expect.any(AbortSignal),
    undefined,
  );
});

test.each(["tile", "reader", "both"])(
  "saving a cold Android PDF from the %s shares acquisition",
  async (entry) => {
    const r = readerFixture(async () => false);
    let ready!: (value: { status: "ready"; size: bigint }) => void;
    r.acquire.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          ready = resolve;
        }),
    );
    const save = vi.fn().mockResolvedValue(undefined);
    setup([pdf()], "en", true, {
      ...r.connection,
      saveCachedAttachment: undefined,
      saveMessageFile: save,
    });
    if (entry !== "reader")
      fireEvent.click(
        screen.getByRole("button", { name: "Download Roadmap.pdf" }),
      );
    fireEvent.click(pdfTrigger());
    await screen.findByRole("button", { name: /Cancel download of/ });
    const button = within(screen.getByRole("dialog")).getByRole("button", {
      name: "Download Roadmap.pdf",
    });
    if (entry !== "tile") fireEvent.click(button);
    expect(save).not.toHaveBeenCalled();
    await act(async () => ready({ status: "ready", size: 12n }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(r.acquire).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ["camera.heic", {}],
  ["camera.heic", { hasPreviewImage: false }],
  ["scan.tiff", {}],
  ["drawing.svg", { mimeType: "image/svg+xml", width: 48, height: 32 }],
  ["design.psd", { mimeType: "image/vnd.adobe.photoshop", width: 48 }],
  ["unprocessed.png", { width: 48 }],
  ["declined.png", { width: 48, height: 32, hasPreviewImage: false }],
] as const)(
  "a host that reads server previews offers download for %s with %j",
  async (name, preview) => {
    const save = vi.fn().mockResolvedValue(undefined);
    setup(
      [
        message({
          files: [
            { id: a, name: "photo.heic", hasPreviewImage: true },
            { id: b, name, ...preview },
          ],
        }),
      ],
      "en",
      true,
      {
        canReadImagePreviews: true,
        draftImageFormats: [],
        canInferPublishedImagePreview: false,
        canReadPdf: true,
        observeOriginal: vi.fn(),
        openCachedPdf: vi.fn(),
        saveMessageFile: save,
      },
    );
    const tile = screen
      .getAllByRole("button", { name: "Download " + name })
      .find((button) => button.dataset.fileId === b);
    if (!tile) throw Error("Missing file tile");
    expect(tile.querySelector(".file-image-thumbnail")).toBeNull();
    fireEvent.click(tile);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    fireEvent.click(
      screen.getByRole("button", { name: "Open attachment photo.heic" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "photo.heic" }),
    ).toBeTruthy();
  },
);

test.each([
  [
    "design.psd",
    { mimeType: "image/vnd.adobe.photoshop", hasPreviewImage: true },
  ],
  [
    "design.psd",
    { mimeType: "image/vnd.adobe.photoshop", width: 48, height: 32 },
  ],
  ["animation.gif", { width: 128, height: 86 }],
  ["animation.gif", { hasPreviewImage: false }],
  ["without-extension", { mimeType: "image/gif", hasPreviewImage: false }],
] as const)(
  "the gallery opens %s with server metadata %j alongside upload-session photos",
  async (name, metadata) => {
    setup(
      [
        message({
          files: [
            {
              id: a,
              name: "panels.jpg",
              mimeType: "image/jpeg",
              width: 48,
              height: 32,
            },
            {
              id: b,
              name: "panorama.png",
              mimeType: "image/png",
              width: 4096,
              height: 512,
            },
            {
              id: c,
              name,
              ...metadata,
            },
          ],
        }),
      ],
      "en",
      true,
      {
        canReadImagePreviews: true,
        draftImageFormats: [],
        canInferPublishedImagePreview: false,
        canReadPdf: true,
        observeOriginal: vi.fn(),
        openCachedPdf: vi.fn(),
      },
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Open attachment panels.jpg/ }),
    );
    expect(
      await screen.findByRole("dialog", { name: "panels.jpg" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next image" }));
    expect(
      await screen.findByRole("dialog", { name: "panorama.png" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next image" }));
    expect(await screen.findByRole("dialog", { name })).toBeTruthy();
  },
);

test.each([
  [900, 600, 480, 320],
  [48, 24, 48, 24],
  [100, 800, 40, 320],
  [900, 20, 900, 20],
])(
  "a %i × %i photo reserves its scaled dimensions before pixel data arrives",
  (width, height, scaledWidth, scaledHeight) => {
    setup([
      message({
        files: [
          {
            id: a,
            name: "photo.png",
            mimeType: "image/png",
            width,
            height,
          },
        ],
      }),
    ]);
    const button = screen.getByRole("button", {
      name: "Open attachment photo.png",
    });
    expect(button.style.getPropertyValue("--image-width")).toBe(
      `${scaledWidth}px`,
    );
    expect(button.style.getPropertyValue("--image-height-limit")).toBe(
      `${scaledHeight}px`,
    );
    expect(
      parseFloat(button.style.getPropertyValue("--image-height-percent")),
    ).toBeCloseTo((100 * height) / width);
  },
);

test("file search marks the photo control offered by the platform", () => {
  render(
    <MediaPreferences
      value={{
        scope: "single-photo-search",
        collapsed: true,
        linkPreviews: true,
      }}
    >
      <Timeline
        rows={[
          message({
            files: [{ id: a, name: "photo.png", mimeType: "image/png" }],
          }),
        ]}
        resultFile={a}
        connected
        scope="search"
        language="en"
        owner={{
          connection: {
            readPostFiles: vi.fn(),
            observeOriginal: vi.fn(),
            canReadImagePreviews: true,
            draftImageFormats: pictureFormats,
            canInferPublishedImagePreview: true,
            canReadPdf: true,
            openCachedPdf: vi.fn(),
          },
          sessionIssue: vi.fn(),
        }}
      />
    </MediaPreferences>,
  );
  if (isMobile) {
    expect(
      screen.queryByRole("button", { name: "Expand photo.png" }),
    ).toBeNull();
  } else {
    const toggle = screen.getByRole("button", { name: "Expand photo.png" });
    expect(toggle.hasAttribute("data-navigation-file")).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.hasAttribute("data-navigation-file")).toBe(false);
  }
  expect(
    screen
      .getByRole("button", { name: /Open attachment photo.png/ })
      .hasAttribute("data-navigation-file"),
  ).toBe(true);
});

test("explicit PDF downloads retry a previous reader failure once per click", async () => {
  const r = readerFixture(async () => false);
  r.acquire
    .mockRejectedValueOnce(Error("offline"))
    .mockRejectedValueOnce(Error("offline"));
  const save = vi.fn().mockResolvedValue("saved");
  setup([pdf()], "en", true, {
    ...r.connection,
    saveCachedAttachment: undefined,
    saveMessageFile: save,
  });
  fireEvent.click(pdfTrigger());
  const dialog = within(await screen.findByRole("dialog"));
  await dialog.findByRole("button", { name: "Try again" });
  const download = dialog.getByRole("button", { name: "Download Roadmap.pdf" });
  await act(async () => fireEvent.click(download));
  expect(r.acquire).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(download));
  expect(r.acquire).toHaveBeenCalledTimes(3);
  expect(save).toHaveBeenCalledTimes(1);
});

test("a video opens on demand, keeps player arrow keys, and stops when the gallery advances", async () => {
  const post = message({
    files: [
      { id: a, name: "clip.mp4", mimeType: "video/mp4" },
      { id: b, name: "frame.png", mimeType: "image/png" },
    ],
  });
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {});
  const open = vi.fn(
    async (
      _post: string | null,
      _id: string,
      _mime: string,
      _online: boolean,
      _signal: AbortSignal,
    ) => ({ url: "ummka-video://localhost/test-clip", local: false }),
  );
  try {
    setup([post], "en", true, {
      openMessageVideo: open,
      canReadImagePreviews: true,
      draftImageFormats: pictureFormats,
      canInferPublishedImagePreview: true,
      canReadPdf: true,
      observeOriginal: vi.fn(),
      openCachedPdf: vi.fn(),
    });
    const tile = screen.getByRole("button", {
      name: "Open attachment clip.mp4",
    });
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(tile);
    const dialog = screen.getByRole("dialog", { name: "clip.mp4" });
    const player =
      await within(dialog).findByLabelText<HTMLVideoElement>("clip.mp4");
    expect(player.getAttribute("src")).toBe(
      "ummka-video://localhost/test-clip",
    );
    expect(player.controls).toBe(true);
    expect(player.autoplay).toBe(false);
    const frame = player.closest(".media-video-frame");
    expect(frame?.hasAttribute("data-ready")).toBe(false);
    fireEvent.loadedMetadata(player);
    expect(frame?.hasAttribute("data-ready")).toBe(true);
    const stage = player.closest<HTMLElement>(".media-stage");
    if (!stage) throw Error("Missing video stage");
    fireEvent.pointerDown(player, { pointerId: 1, button: 0, isPrimary: true });
    fireEvent.pointerUp(stage, { pointerId: 1, button: 0, isPrimary: true });
    fireEvent.click(stage);
    expect(screen.getByRole("dialog", { name: "clip.mp4" })).toBe(dialog);
    expect(open.mock.calls[0].slice(0, 4)).toEqual([
      post.id,
      a,
      "video/mp4",
      true,
    ]);
    fireEvent.change(within(dialog).getByLabelText("Playback speed"), {
      target: { value: "1.5" },
    });
    expect(player.playbackRate).toBe(1.5);
    fireEvent.keyDown(player, { key: "ArrowRight" });
    expect(screen.getByRole("dialog", { name: "clip.mp4" })).toBe(dialog);
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    const photo = screen.getByRole("dialog", { name: "frame.png" });
    expect(open.mock.calls[0][4].aborted).toBe(true);
    expect(pause).toHaveBeenCalled();
    fireEvent.click(within(photo).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(tile));
  } finally {
    pause.mockRestore();
  }
});

test("a cached published video preserves its lease, position and speed offline and on reconnect", async () => {
  const post = message({
    files: [{ id: a, name: "clip.mp4", mimeType: "video/mp4" }],
  });
  const open = vi.fn(
    async (
      _post: string | null,
      _id: string,
      _mime: string,
      _online: boolean,
      _signal: AbortSignal,
    ) => ({ url: "ummka-video://localhost/cached", local: true }),
  );
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {});
  const { change } = setup([post], "en", true, {
    openMessageVideo: open,
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    observeOriginal: vi.fn(),
    openCachedPdf: vi.fn(),
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Open attachment clip.mp4" }),
  );
  const dialog = screen.getByRole("dialog", { name: "clip.mp4" });
  const player =
    await within(dialog).findByLabelText<HTMLVideoElement>("clip.mp4");
  player.currentTime = 2;
  fireEvent.change(within(dialog).getByLabelText("Playback speed"), {
    target: { value: "1.5" },
  });
  for (const connected of [false, true]) {
    change([post], connected);
    expect(within(dialog).getByLabelText("clip.mp4")).toBe(player);
    expect(player.currentTime).toBe(2);
    expect(player.playbackRate).toBe(1.5);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][4].aborted).toBe(false);
    expect(pause).not.toHaveBeenCalled();
  }
});

test("stepping to a pending file revokes the playing video and disables its controls", async () => {
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {});
  try {
    const open = vi.fn(
      async (
        _post: string | null,
        _id: string,
        _mime: string,
        _online: boolean,
        _signal: AbortSignal,
      ) => ({ url: "ummka-video://localhost/clip", local: false }),
    );
    const connection = {
      openMessageVideo: open,
      readPostFiles: vi.fn(),
      readMessageDocument: vi.fn(),
      canReadImagePreviews: true,
      draftImageFormats: pictureFormats,
      canInferPublishedImagePreview: true,
      canReadPdf: true,
      observeOriginal: vi.fn(),
      openCachedPdf: vi.fn(),
    };
    const rows = [
      { id: a, name: "Movie.mp4" },
      { id: b, name: "Notes.md" },
    ];
    const pending = vi.fn(() => new Promise<never>(() => {}));
    render(
      <RefreshingFileList
        connection={connection}
        rows={rows}
        pending={pending}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Open attachment Movie.mp4/ }),
    );
    const player = await waitFor(() => {
      const video = document.querySelector("video");
      if (!video) throw Error("Waiting for player");
      return video;
    });
    fireEvent.loadedMetadata(player);
    const dialog = await screen.findByRole("dialog", { name: "Movie.mp4" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Next file" }));
    await waitFor(() => expect(pending).toHaveBeenCalledTimes(1));
    expect(open.mock.calls[0][4].aborted).toBe(true);
    expect(player.controls).toBe(false);
    expect(player.closest("[inert]")).toBeTruthy();
    expect(pause).toHaveBeenCalled();
  } finally {
    cleanup();
    pause.mockRestore();
  }
});

test.each([
  { pending: false, transientError: false },
  { pending: true, transientError: false },
  { pending: false, transientError: true },
])(
  "offline Channel Files opens the cached original (pending lookup: $pending, transient failure: $transientError)",
  async ({ pending, transientError }) => {
    const pause = vi
      .spyOn(HTMLMediaElement.prototype, "pause")
      .mockImplementation(() => {});
    try {
      const file = { id: a, name: "Movie.mp4", channelId: room, postId: b };
      const account = {
        readFileSearchPage: vi.fn().mockResolvedValue({
          items: [file],
          isEnd: true,
          firstInaccessibleFileTime: 0,
        }),
        readChannelIdentity: vi.fn(),
        readChannelFile: vi.fn(
          (_channel: string, _file: string, _signal: AbortSignal) =>
            new Promise<never>(() => {}),
        ),
      };
      const open = vi.fn(async () => ({
        url: "ummka-video://localhost/cached",
        local: true,
      }));
      if (transientError) open.mockRejectedValueOnce(Error("unavailable"));
      const connection = {
        openMessageVideo: open,
        readPostFiles: vi.fn(),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        observeOriginal: vi.fn(),
        openCachedPdf: vi.fn(),
      };
      const list = (online: boolean) => (
        <ChannelFileListing
          connection={connection}
          account={account}
          online={online}
        />
      );
      const view = render(list(true));
      await screen.findByRole("button", { name: /Open attachment Movie.mp4/ });
      const tile = screen.getByRole("button", {
        name: /Open attachment Movie.mp4/,
      });
      if (pending) {
        fireEvent.click(tile);
        await waitFor(() =>
          expect(account.readChannelFile).toHaveBeenCalledTimes(1),
        );
      }
      view.rerender(list(false));
      if (pending)
        expect(account.readChannelFile.mock.calls[0][2].aborted).toBe(true);
      else fireEvent.click(tile);
      if (transientError) {
        expect(await screen.findByText("Couldn’t load the video")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      }
      const player = await waitFor(() => {
        const video = document.querySelector("video");
        if (!video) throw Error("Waiting for cached video");
        return video;
      });
      expect(open).toHaveBeenCalledTimes(transientError ? 2 : 1);
      expect(open).toHaveBeenCalledWith(
        b,
        a,
        "video/mp4",
        false,
        expect.any(AbortSignal),
        undefined,
        expect.any(Number),
      );
      expect(account.readChannelFile).toHaveBeenCalledTimes(pending ? 1 : 0);
      fireEvent.loadedMetadata(player);
      expect(
        await screen.findByRole("dialog", { name: "Movie.mp4" }),
      ).toBeTruthy();
    } finally {
      cleanup();
      pause.mockRestore();
    }
  },
);

test("Channel Files reveals a slow video once and keeps focus on Close when metadata arrives", async () => {
  const file = { id: a, postId: b, channelId: room, name: "Slow.mp4" };
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  render(
    <ChannelFileListing
      connection={{
        readPostFiles: vi.fn(),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        observeOriginal: vi.fn(),
        openCachedPdf: vi.fn(),
        openMessageVideo: vi.fn().mockResolvedValue({
          url: "ummka-video://localhost/movie",
          local: false,
        }),
      }}
      account={{
        readFileSearchPage: vi.fn().mockResolvedValue({
          items: [file],
          isEnd: true,
          firstInaccessibleFileTime: 0,
        }),
        readChannelIdentity: vi.fn(),
        readChannelFile: vi.fn().mockResolvedValue({ file, postId: b }),
      }}
      online
    />,
  );
  const tile = await screen.findByRole("button", {
    name: "Open attachment Slow.mp4",
  });
  vi.useFakeTimers();
  try {
    tile.focus();
    fireEvent.click(tile);
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(tile);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByText("Loading video…")).toBeTruthy();
    const modal = screen.getByRole("dialog", { name: "Slow.mp4" });
    const close = within(modal).getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(close);
    fireEvent.loadedMetadata(
      within(modal).getByLabelText("Slow.mp4", { selector: "video" }),
    );
    expect(screen.queryByText("Loading video…")).toBeNull();
    expect(document.activeElement).toBe(close);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.queryByRole("alert")).toBeNull();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("Channel Files shares one retryable opening deadline across descriptor and video", async () => {
  const file = { id: a, postId: b, channelId: room, name: "Deadline.mp4" };
  const lookup = vi.fn(
    (_channel: string, _file: string, _signal: AbortSignal) =>
      new Promise<{ file: typeof file; postId: string }>(() => {}),
  );
  const open = vi.fn(
    (
      _post: string | null,
      _id: string,
      _mime: string,
      _online: boolean,
      _signal: AbortSignal,
    ) =>
      Promise.resolve({ url: "ummka-video://localhost/movie", local: false }),
  );
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  render(
    <ChannelFileListing
      connection={{
        readPostFiles: vi.fn(),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        observeOriginal: vi.fn(),
        openCachedPdf: vi.fn(),
        openMessageVideo: open,
      }}
      account={{
        readFileSearchPage: vi.fn().mockResolvedValue({
          items: [file],
          isEnd: true,
          firstInaccessibleFileTime: 0,
        }),
        readChannelIdentity: vi.fn(),
        readChannelFile: lookup,
      }}
      online
    />,
  );
  const tile = await screen.findByRole("button", {
    name: /Open attachment Deadline.mp4/,
  });
  vi.useFakeTimers();
  try {
    fireEvent.click(tile);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(lookup.mock.calls[0][2].aborted).toBe(true);
    expect(open).not.toHaveBeenCalled();
    lookup.mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ file, postId: b }), 20_000),
        ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(open).toHaveBeenCalledOnce();
    await act(() => vi.advanceTimersByTimeAsync(9999));
    expect(open.mock.calls[0][4].aborted).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(open.mock.calls[0][4].aborted).toBe(true);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test.each([true, false])(
  "Channel Files keeps the permitted original for an unavailable GIF preview (downloads %s)",
  async (allowed) => {
    const file = { id: b, name: "two-frames.gif", hasPreviewImage: false };
    const save = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const acquire = vi.fn().mockRejectedValue(new Error("No preview"));
    const connection = {
      readPostFiles: vi.fn(),
      canReadImagePreviews: true,
      draftImageFormats: [],
      canInferPublishedImagePreview: false,
      canReadPdf: true,
      observeOriginal: vi.fn(),
      openCachedPdf: vi.fn(),
      imageSources: { peek: () => undefined, acquire },
      lifetime: new AbortController().signal,
      saveMessageFile: save,
    };
    render(
      <MediaDownloads value={allowed}>
        <RefreshingFileList
          connection={connection}
          rows={[file]}
          pending={async () => ({ file, postId: a })}
        />
      </MediaDownloads>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Open attachment two-frames.gif/ }),
    );
    const message = await screen.findByRole("alert");
    const status = message.closest<HTMLElement>("[data-file-open-error]");
    if (!status) throw Error("Missing file error row");
    expect(status.textContent).toContain("Couldn’t load the preview.");
    expect(
      within(status).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    const download = within(status).queryByRole("button", {
      name: "Download two-frames.gif",
    });
    if (!allowed) {
      expect(download).toBeNull();
      return;
    }
    if (!download) throw Error("Missing original download");
    fireEvent.click(download);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        a,
        b,
        file.name,
        true,
        expect.any(AbortSignal),
        undefined,
      ),
    );
    expect(save).toHaveBeenCalledOnce();
  },
);

test("an undecodable file-list video can still save the authorized original", async () => {
  const file = {
    id: a,
    postId: b,
    channelId: room,
    name: "unplayable.mp4",
    mimeType: "video/mp4",
  };
  const save = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const connection = {
    readPostFiles: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    observeOriginal: vi.fn(),
    openCachedPdf: vi.fn(),
    openMessageVideo: vi.fn().mockResolvedValue({
      url: "ummka-video://localhost/movie",
      local: false,
    }),
    saveMessageFile: save,
  };
  const account = {
    readFileSearchPage: vi.fn().mockResolvedValue({
      items: [file],
      isEnd: true,
      firstInaccessibleFileTime: 0,
    }),
    readChannelIdentity: vi.fn(),
    readChannelFile: vi.fn().mockResolvedValue({ file, postId: b }),
  };
  render(
    <ChannelFileListing connection={connection} account={account} online />,
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: /Open attachment unplayable.mp4/,
    }),
  );
  const video = await screen.findByLabelText("unplayable.mp4", {
    selector: "video",
  });
  fireEvent.error(video);
  await screen.findByText("Couldn’t load the video");
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Download unplayable.mp4" }),
  );
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      b,
      a,
      file.name,
      true,
      expect.any(AbortSignal),
      undefined,
    ),
  );
});

test.each([true, false])(
  "a server ignoring Range offers only permitted recovery (downloads %s)",
  async (allowed) => {
    const post = message({
      files: [{ id: a, name: "clip.mov", mimeType: "video/quicktime" }],
    });
    const save = vi.fn().mockResolvedValue(undefined);
    setup(
      [post],
      "en",
      true,
      {
        openMessageVideo: vi
          .fn()
          .mockRejectedValue(allowed ? { video: "wholeFile" } : "disabled"),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        observeOriginal: vi.fn(),
        openCachedPdf: vi.fn(),
        saveMessageFile: save,
      },
      undefined,
      allowed,
    );
    const tile = screen.getByRole("button", {
      name: "Open attachment clip.mov",
    });
    fireEvent.click(tile);
    const error = await screen.findByRole("alert");
    expect(error.textContent).toContain("Video preview unavailable");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    const button = screen.queryByRole("button", { name: "Download video" });
    if (allowed) {
      if (!button) throw Error("Missing download action");
      fireEvent.click(button);
      await waitFor(() => expect(save).toHaveBeenCalledOnce());
    } else {
      expect(button).toBeNull();
      expect(error.textContent).not.toContain("only sends the whole video");
      expect(error.textContent).toContain(
        "Downloads are disabled on this device",
      );
    }
  },
);

test.each([false, true])(
  "a pre-metadata error preserves the focus owner after retry (header: %s)",
  async (header) => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const open = vi
      .fn()
      .mockRejectedValueOnce({ video: "network" })
      .mockResolvedValue({
        url: "ummka-video://localhost/movie",
        local: false,
      });
    setup(
      [
        message({
          files: [{ id: a, name: "clip.mp4", mimeType: "video/mp4" }],
        }),
      ],
      "en",
      true,
      {
        openMessageVideo: open,
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        observeOriginal: vi.fn(),
        openCachedPdf: vi.fn(),
      },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open attachment clip.mp4" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    const next = await screen.findByLabelText("clip.mp4", {
      selector: "video",
    });
    const close = screen.getByRole("button", { name: "Close" });
    if (header) close.focus();
    fireEvent.error(next);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(header ? close : retry);
  },
);

test.each(["pending range", "unresponsive diagnosis"])(
  "metadata expiry still offers recovery with a %s",
  async (scenario) => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const failure = vi.fn((expired = false) =>
      expired && scenario === "pending range"
        ? Promise.resolve("network" as const)
        : new Promise<never>(() => {}),
    );
    setup(
      [
        message({
          files: [{ id: a, name: "clip.mp4", mimeType: "video/mp4" }],
        }),
      ],
      "en",
      true,
      {
        openMessageVideo: vi.fn().mockResolvedValue({
          url: "ummka-video://localhost/movie",
          local: false,
          failure,
        }),
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        observeOriginal: vi.fn(),
        openCachedPdf: vi.fn(),
      },
    );
    vi.useFakeTimers();
    try {
      fireEvent.click(
        screen.getByRole("button", { name: "Open attachment clip.mp4" }),
      );
      await act(() => vi.advanceTimersByTimeAsync(500));
      if (scenario === "unresponsive diagnosis")
        fireEvent.error(
          screen.getByLabelText("clip.mp4", { selector: "video" }),
        );
      await act(() => vi.advanceTimersByTimeAsync(29500));
      expect(failure).toHaveBeenCalledWith(true);
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.queryByText("Loading video…")).toBeNull();
      expect(
        Boolean(screen.queryByText("Check your connection and try again.")),
      ).toBe(scenario === "pending range");
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test.each([false, true])(
  "a failed video seek preserves retry or header focus (focus moved: %s)",
  async (moveFocus) => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const failure = vi.fn().mockResolvedValue("network");
    const open = vi.fn().mockResolvedValue({
      url: "ummka-video://localhost/movie",
      local: false,
      failure,
    });
    setup(
      [
        message({
          files: [{ id: a, name: "clip.mp4", mimeType: "video/mp4" }],
        }),
      ],
      "en",
      true,
      {
        openMessageVideo: open,
        canReadImagePreviews: true,
        draftImageFormats: pictureFormats,
        canInferPublishedImagePreview: true,
        canReadPdf: true,
        observeOriginal: vi.fn(),
        openCachedPdf: vi.fn(),
      },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open attachment clip.mp4" }),
    );
    const player = await screen.findByLabelText("clip.mp4", {
      selector: "video",
    });
    fireEvent.loadedMetadata(player);
    player.focus();
    fireEvent.error(player);
    await screen.findByText("Check your connection and try again.");
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    const next = await screen.findByLabelText("clip.mp4", {
      selector: "video",
    });
    const close = screen.getByRole("button", { name: "Close" });
    if (moveFocus) close.focus();
    fireEvent.loadedMetadata(next);
    expect(document.activeElement).toBe(moveFocus ? close : next);
    expect(open).toHaveBeenCalledTimes(2);
  },
);
