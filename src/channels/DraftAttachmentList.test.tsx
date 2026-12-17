import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type {
  ImageAddress,
  ImageTarget,
} from "../mattermost/account-image-sources.ts";
import { CachedPdfError } from "../mattermost/cached-pdf.ts";
import {
  pictureFormats,
  standardPictureFormats,
} from "../mattermost/picture-formats.ts";
import type { DraftAttachment } from "./composer-attachments.ts";
import type { DraftFile } from "./composer-file-workspace.ts";
import "./workspace-dom.test-utils.ts";
import { AttachmentWindow } from "./attachment-window.ts";
import { DraftAttachmentList } from "./DraftAttachmentList.tsx";
import { useAttachmentWindow } from "./PublishedAttachments.tsx";

import { canShowPicture } from "./post-attachment-cards.ts";

test.each(["avif", "bmp", "tiff"])(
  "a local %s uses the native reader only where supported, while a server rendition is available everywhere",
  (extension) => {
    const host = {
      canReadImagePreviews: true,
      draftImageFormats: standardPictureFormats,
      canInferPublishedImagePreview: false,
    };
    const file = { id: "local", name: `photo.${extension}` };
    expect(canShowPicture(file, host, true)).toBe(false);
    expect(canShowPicture({ ...file, hasPreviewImage: true }, host)).toBe(true);
  },
);

test("taking a selected image out of a composer retires the native reader before its thumbnail resolves", async () => {
  let see: (() => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(update: (entries: { isIntersecting: boolean }[]) => void) {
        see = () => update([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  try {
    let finish: ((address: ImageAddress) => void) | undefined;
    const acquire = vi.fn(
      (_source: ImageTarget, _signal: AbortSignal) =>
        new Promise<ImageAddress>((resolve) => {
          finish = resolve;
        }),
    );
    const file: DraftFile = {
      id: "draft-id",
      workspace: 1,
      document: { name: "photo.png", mimeType: "image/png", size: "72" },
      upload: { kind: "selected" },
    };
    const imageAccount = {
      online: true,
      lifetime: new AbortController().signal,
      imageSources: { peek: () => undefined, acquire },
    };
    const props = {
      imageAccount,
      channelId: "c".repeat(26),
      online: true,
      files: [file],
      language: "en" as const,
      thread: true,
      disabled: false,
      notice: null,
      field: { current: null },
      remove: async () => true,
      retry: async () => true,
    };
    const view = render(<DraftAttachmentList {...props} />);
    act(() => see?.());
    expect(acquire).toHaveBeenCalledWith(
      { kind: "draft", workspace: 1, file: "draft-id" },
      expect.any(AbortSignal),
    );
    const active = acquire.mock.calls[0][1];
    view.rerender(
      <DraftAttachmentList
        {...props}
        online={false}
        imageAccount={{ ...imageAccount, online: false }}
      />,
    );
    expect(active.aborted).toBe(false);
    expect(acquire).toHaveBeenCalledTimes(1);
    view.rerender(<DraftAttachmentList {...props} files={[]} />);
    expect(active.aborted).toBe(true);
    await act(async () =>
      finish?.({
        url: "ummka-image://localhost/released",
        result: async () => null,
      }),
    );
    expect(view.container.querySelector("img")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

function DraftPreviewFixture({
  online = true,
  file,
  connection,
}: {
  file: DraftAttachment;
  online?: boolean;
  connection: Parameters<typeof useAttachmentWindow>[0]["connection"];
}) {
  const owner = useAttachmentWindow(
    { connection, online, sessionIssue: vi.fn() },
    "c".repeat(26),
    "General",
  );
  return (
    <AttachmentWindow value={owner}>
      <output aria-label="Back owner">
        {owner.backOwner ? "preview" : "composer"}
      </output>
      <DraftAttachmentList
        channelId={"c".repeat(26)}
        online={online}
        files={[file]}
        language="en"
        thread={false}
        disabled={false}
        notice={null}
        field={{ current: null }}
        remove={async () => true}
        retry={async () => true}
      />
    </AttachmentWindow>
  );
}

test("a draft photo keeps its selected-file image grant when connectivity changes", async () => {
  const file: DraftFile = {
    id: "local",
    workspace: 9,
    document: { name: "photo.heic", mimeType: "image/heic", size: "20" },
    upload: { kind: "selected" },
  };
  const address = {
    url: "ummka-image://localhost/local",
    result: async () => null,
  };
  const acquire = vi.fn(
    async (_source: unknown, _signal: AbortSignal) => address,
  );
  const connection = {
    lifetime: new AbortController().signal,
    readPostFiles: vi.fn(),
    observeOriginal: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: false,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
    openDraftPreview: vi.fn().mockResolvedValue({ id: file.id, workspace: 99 }),
    imageSources: { peek: () => address, acquire },
  };
  const view = render(
    <DraftPreviewFixture connection={connection} file={file} />,
  );
  fireEvent.click(
    within(view.container).getByRole("button", { name: "photo.heic" }),
  );
  const modal = await within(document.body).findByRole("dialog", {
    name: "photo.heic",
  });
  const frame = within(modal).getByAltText("");
  fireEvent.load(frame);
  const grant = acquire.mock.calls.find(
    ([target]) => (target as { preview?: boolean }).preview,
  )?.[1];
  expect(grant?.aborted).toBe(false);
  view.rerender(
    <DraftPreviewFixture connection={connection} file={file} online={false} />,
  );
  view.rerender(<DraftPreviewFixture connection={connection} file={file} />);
  expect(within(modal).getByAltText("")).toBe(frame);
  expect(grant?.aborted).toBe(false);
  view.rerender(
    <DraftPreviewFixture connection={connection} file={file} online={false} />,
  );
  fireEvent.error(frame);
  fireEvent.click(within(modal).getByRole("button", { name: "Try again" }));
  expect(within(modal).getByAltText("")).toBeTruthy();
  expect(acquire).toHaveBeenLastCalledWith(
    { kind: "draft", workspace: 99, file: "local", preview: true, retry: 1 },
    expect.any(AbortSignal),
  );
  view.unmount();
  expect(grant?.aborted).toBe(true);
});

test("removing the pending draft preview returns Back to the composer", async () => {
  const file: DraftAttachment = {
    id: "f".repeat(26),
    name: "pending.md",
    size: 20,
  };
  const sibling = { ...file, id: "d".repeat(26), name: "sibling.md" };
  const connection = {
    readPostFiles: vi.fn(),
    readMessageDocument: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
    observeOriginal: vi.fn(),
    readChannelFile: vi.fn().mockImplementation(() => new Promise(() => {})),
  };
  const view = render(
    <DraftPreviewFixture connection={connection} file={file} />,
  );
  const page = within(view.container);
  fireEvent.click(page.getByRole("button", { name: "pending.md" }));
  expect(page.getByLabelText("Back owner").textContent).toBe("preview");
  view.rerender(<DraftPreviewFixture connection={connection} file={sibling} />);
  expect(page.getByLabelText("Back owner").textContent).toBe("composer");
  expect(connection.readChannelFile.mock.calls[0][2].aborted).toBe(true);
});

test.each(["selected", "ready"] as const)(
  "a %s WebP draft without an advertised preview skips the thumbnail",
  (kind) => {
    const file: DraftFile = {
      id: "local-key",
      workspace: 9,
      document: { name: "drawing.webp", mimeType: "image/webp", size: "20" },
      upload:
        kind === "ready"
          ? { kind, id: "f".repeat(26), name: "drawing.webp", size: "20" }
          : { kind },
    };
    const acquire = vi.fn();
    const connection = {
      canReadImagePreviews: true,
      draftImageFormats: [],
      canInferPublishedImagePreview: false,
      canReadPdf: true,
      readPostFiles: vi.fn(),
      openCachedPdf: vi.fn(),
      observeOriginal: vi.fn(),
      openDraftPreview: vi.fn(),
      imageSources: { acquire, peek: vi.fn() },
      lifetime: new AbortController().signal,
    };
    const view = render(
      <DraftPreviewFixture connection={connection} file={file} />,
    );
    const button = within(view.container).getByRole("button", {
      name: "drawing.webp",
    });
    expect(button.closest("li")?.hasAttribute("data-thumbnail")).toBe(false);
    expect(acquire).not.toHaveBeenCalled();
  },
);

test("a confirmed upload uses its server thumbnail under the published-file rules", async () => {
  const local: DraftFile = {
    id: "local-key",
    workspace: 9,
    document: { name: "photo", mimeType: null, size: "20" },
    upload: { kind: "processing", bytesRead: "20" },
  };
  const id = "f".repeat(26);
  const remote = {
    kind: "ready" as const,
    id,
    name: "photo",
    size: "20",
    mimeType: "image/jpeg",
    width: 24,
    height: 48,
    hasPreviewImage: true,
  };
  const address = {
    url: "ummka-image://localhost/server",
    result: async () => null,
  };
  const acquire = vi.fn().mockResolvedValue(address);
  const connection = {
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: false,
    canReadPdf: true,
    readPostFiles: vi.fn(),
    readChannelFile: vi.fn().mockResolvedValue({ file: remote, postId: null }),
    openCachedPdf: vi.fn(),
    observeOriginal: vi.fn(),
    openDraftPreview: vi.fn(),
    imageSources: { acquire, peek: () => address },
    lifetime: new AbortController().signal,
  };
  const view = render(
    <DraftPreviewFixture connection={connection} file={local} />,
  );
  const tile = within(view.container)
    .getByRole("button", { name: "photo" })
    .closest("li");
  expect(tile?.hasAttribute("data-thumbnail")).toBe(false);
  view.rerender(
    <DraftPreviewFixture
      connection={connection}
      file={{ ...local, upload: remote }}
    />,
  );
  expect(tile?.hasAttribute("data-thumbnail")).toBe(true);
  await waitFor(() =>
    expect(acquire).toHaveBeenCalledWith(
      {
        kind: "attachment",
        request: {
          fileId: id,
          variant: "thumbnail",
          access: "obtain",
          maxWidth: 128,
          maxHeight: 128,
        },
      },
      expect.any(AbortSignal),
    ),
  );
  view.rerender(
    <DraftPreviewFixture
      online={false}
      connection={connection}
      file={{ ...local, upload: remote }}
    />,
  );
  fireEvent.click(
    within(view.container).getByRole("button", { name: remote.name }),
  );
  await waitFor(() =>
    expect(acquire).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "attachment",
        request: expect.objectContaining({
          fileId: id,
          variant: "preview",
          access: "cache",
        }),
      }),
      expect.any(AbortSignal),
    ),
  );
  fireEvent.click(within(document.body).getByRole("button", { name: "Close" }));
  const readyFile = { ...local, upload: remote };
  const display = (online: boolean) => (
    <DraftPreviewFixture
      online={online}
      connection={connection}
      file={readyFile}
    />
  );
  // Native selection may already resolve to a server ID while the composer
  // is still showing its processing state.
  connection.openDraftPreview.mockResolvedValue({ id });
  view.rerender(<DraftPreviewFixture connection={connection} file={local} />);
  const openReady = () =>
    fireEvent.click(
      within(view.container).getByRole("button", { name: remote.name }),
    );
  connection.readChannelFile.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.click(
    within(view.container).getByRole("button", { name: local.document.name }),
  );
  await within(document.body).findByText("You don’t have access to this file.");
  view.rerender(display(true));
  await waitFor(() => expect(tile?.hasAttribute("data-thumbnail")).toBe(false));
  fireEvent.click(within(document.body).getByRole("button", { name: "Close" }));
  view.rerender(display(false));
  acquire.mockClear();
  openReady();
  expect(
    await within(document.body).findByText(
      "You don’t have access to this file.",
    ),
  ).toBeTruthy();
  expect(acquire).not.toHaveBeenCalled();
  fireEvent.click(within(document.body).getByRole("button", { name: "Close" }));
  view.rerender(display(true));
  openReady();
  await waitFor(() => expect(tile?.hasAttribute("data-thumbnail")).toBe(true));
  fireEvent.click(within(document.body).getByRole("button", { name: "Close" }));
  const gif = { mimeType: "image/gif", hasPreviewImage: undefined };
  for (const [change, thumbnail] of [
    [{ hasPreviewImage: false }, false],
    [{ archived: true }, false],
    [{ ...gif, archived: true }, false],
    [gif, true],
  ] as const) {
    view.rerender(
      <DraftPreviewFixture
        connection={connection}
        file={{ ...local, upload: { ...remote, ...change } }}
      />,
    );
    expect(tile?.hasAttribute("data-thumbnail")).toBe(thumbnail);
  }
  expect(connection.openDraftPreview).toHaveBeenCalledTimes(1);
});

test("Linux keeps an open HEIC draft local through upload and uses server metadata on reopening", async () => {
  const name = "camera.heic";
  const file: DraftFile = {
    id: "local-key",
    workspace: 9,
    document: { name, mimeType: "image/heic", size: "20" },
    upload: { kind: "processing", bytesRead: "20" },
  };
  const id = "f".repeat(26);
  const remote = { id, name, mimeType: "image/heic", hasPreviewImage: false };
  const address = {
    url: "ummka-image://localhost/local",
    result: async () => null,
  };
  const connection = {
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: false,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
    readPostFiles: vi.fn(),
    observeOriginal: vi.fn(),
    saveMessageFile: vi.fn(),
    openDraftPreview: vi.fn().mockResolvedValue({ id: file.id, workspace: 99 }),
    readChannelFile: vi.fn().mockResolvedValue({ file: remote, postId: null }),
    imageSources: {
      acquire: vi.fn().mockResolvedValue(address),
      peek: () => address,
    },
    lifetime: new AbortController().signal,
  };
  const view = render(
    <DraftPreviewFixture connection={connection} file={file} />,
  );
  const button = within(view.container).getByRole("button", { name });
  expect(button.closest("li")?.hasAttribute("data-thumbnail")).toBe(true);
  // jsdom has no layout. The viewer restores focus only to a visible tile.
  vi.spyOn(button, "getClientRects").mockReturnValue([
    new DOMRect(0, 0, 100, 30),
  ] as unknown as DOMRectList);
  button.focus();
  fireEvent.click(button);
  const page = within(document.body);
  const dialog = await page.findByRole("dialog", { name });
  const image = await within(dialog).findByAltText("");
  fireEvent.load(image);
  view.rerender(
    <DraftPreviewFixture
      connection={connection}
      file={{
        ...file,
        upload: { kind: "ready", id, name, size: "20" },
      }}
    />,
  );
  expect(within(dialog).getByAltText("")).toBe(image);
  expect(connection.readChannelFile).not.toHaveBeenCalled();
  expect(button.closest("li")?.hasAttribute("data-thumbnail")).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(button));
  fireEvent.click(button);
  await waitFor(() =>
    expect(connection.readChannelFile).toHaveBeenCalledWith(
      "c".repeat(26),
      id,
      expect.any(AbortSignal),
    ),
  );
  expect(connection.openDraftPreview).toHaveBeenCalledTimes(1);
});

test("a missing selected PDF asks for a new selection without fetching a server file", async () => {
  const file: DraftFile = {
    id: "local",
    workspace: 9,
    document: { name: "sample.pdf", mimeType: "application/pdf", size: "20" },
    upload: { kind: "selected" },
  };
  const connection = {
    readPostFiles: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn().mockRejectedValue(new CachedPdfError("missing")),
    observeOriginal: vi.fn(),
    openDraftPreview: vi.fn().mockResolvedValue({ id: file.id, workspace: 99 }),
  };
  const view = render(
    <DraftPreviewFixture connection={connection} file={file} />,
  );
  fireEvent.click(
    within(view.container).getByRole("button", { name: "sample.pdf" }),
  );
  const modal = within(
    await within(document.body).findByRole("dialog", { name: "sample.pdf" }),
  );
  await modal.findByText("Select the PDF again to open it.");
  expect(modal.queryByRole("button", { name: "Get file" })).toBeNull();
  expect(connection.observeOriginal).not.toHaveBeenCalled();
  fireEvent.click(modal.getByRole("button", { name: "Close" }));
  expect(within(document.body).queryByRole("dialog")).toBeNull();
});

test("a draft Markdown attachment opens the same reader before and after upload", async () => {
  const local: DraftFile = {
    id: "local-key",
    workspace: 9,
    document: { name: "notes.md", mimeType: "text/markdown", size: "20" },
    upload: { kind: "selected" },
  };
  const remote = "f".repeat(26);
  const readMessageDocument = vi.fn().mockResolvedValue("# Draft contents");
  const connection = {
    readPostFiles: vi.fn(),
    canReadImagePreviews: false,
    draftImageFormats: [],
    canInferPublishedImagePreview: false,
    canReadPdf: false,
    openCachedPdf: vi.fn(),
    observeOriginal: vi.fn(),
    readMessageDocument,
    openDraftPreview: vi
      .fn()
      .mockResolvedValue({ id: local.id, workspace: 99 }),
    readChannelFile: vi.fn().mockResolvedValue({
      postId: null,
      file: { id: remote, name: "notes.md", mimeType: "text/markdown" },
    }),
  };
  const view = render(
    <DraftPreviewFixture connection={connection} file={local} />,
  );
  const page = within(document.body);
  fireEvent.click(
    within(view.container).getByRole("button", { name: "notes.md" }),
  );
  const dialog = await page.findByRole("dialog", { name: "notes.md" });
  await within(dialog).findByRole("heading", { name: "Draft contents" });
  expect(within(dialog).queryByRole("button", { name: /Download/ })).toBeNull();
  expect(readMessageDocument).toHaveBeenLastCalledWith(
    null,
    local.id,
    false,
    expect.any(AbortSignal),
    99,
  );
  view.rerender(
    <DraftPreviewFixture
      connection={connection}
      file={{
        ...local,
        upload: { kind: "ready", id: remote, name: "notes.md", size: "20" },
      }}
    />,
  );
  expect(readMessageDocument).toHaveBeenCalledTimes(1);
  expect(page.getByRole("dialog", { name: "notes.md" })).toBe(dialog);
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(connection.openDraftPreview.mock.calls[0][2].aborted).toBe(true);
  fireEvent.click(
    within(view.container).getByRole("button", { name: "notes.md" }),
  );
  await within(
    await page.findByRole("dialog", { name: "notes.md" }),
  ).findByRole("heading", { name: "Draft contents" });
  expect(readMessageDocument).toHaveBeenLastCalledWith(
    null,
    remote,
    true,
    expect.any(AbortSignal),
    undefined,
  );
  view.unmount();
});

test.each(["notes.md", "archive.zip", "manual.pdf", "photo.png"])(
  "a recovered %s stays removable when its host has no reader or export command",
  (name) => {
    const file = { id: "f".repeat(26), name, size: 25 };
    const connection = {
      readPostFiles: vi.fn(),
      canReadImagePreviews: false,
      draftImageFormats: [],
      canInferPublishedImagePreview: false,
      canReadPdf: false,
      openCachedPdf: vi.fn(),
      observeOriginal: vi.fn(),
      readChannelFile: vi.fn(),
    };
    const view = render(
      <DraftPreviewFixture connection={connection} file={file} />,
    );
    const scope = within(view.container);
    const tile = scope.getByRole<HTMLButtonElement>("button", { name });
    expect(tile.disabled).toBe(true);
    fireEvent.click(tile);
    expect(connection.readChannelFile).not.toHaveBeenCalled();
    expect(
      scope.getByRole<HTMLButtonElement>("button", { name: "Remove " + name })
        .disabled,
    ).toBe(false);
  },
);

test("resolving an untyped draft as a PDF does not open a missing decoder", async () => {
  const file = { id: "f".repeat(26), name: "manual", size: 25 };
  const connection = {
    canReadImagePreviews: false,
    draftImageFormats: [],
    canInferPublishedImagePreview: false,
    canReadPdf: false,
    readPostFiles: vi.fn(),
    openCachedPdf: vi.fn(),
    observeOriginal: vi.fn(),
    readMessageDocument: vi.fn(),
    readChannelFile: vi.fn().mockResolvedValue({
      postId: null,
      file: { ...file, mimeType: "application/pdf" },
    }),
  };
  const view = render(
    <DraftPreviewFixture connection={connection} file={file} />,
  );
  fireEvent.click(
    within(view.container).getByRole("button", { name: "manual" }),
  );
  await within(view.container).findByText("Couldn’t load the preview.");
  expect(connection.readChannelFile).toHaveBeenCalledOnce();
  expect(connection.openCachedPdf).not.toHaveBeenCalled();
  expect(connection.readMessageDocument).not.toHaveBeenCalled();
  expect(within(document.body).queryByRole("dialog")).toBeNull();
});

function DraftRemovalFixture() {
  const first = { id: "a".repeat(26), name: "first.zip", size: 25 };
  const next = { id: "b".repeat(26), name: "second.zip", size: 25 };
  const [files, setFiles] = useState([first, next]);
  const field = useRef<HTMLTextAreaElement>(null);
  const pane = useAttachmentWindow(
    {
      connection: {
        canReadImagePreviews: false,
        draftImageFormats: [],
        canInferPublishedImagePreview: false,
        canReadPdf: false,
        readPostFiles: vi.fn(),
        openCachedPdf: vi.fn(),
        observeOriginal: vi.fn(),
      },
      online: true,
      sessionIssue: vi.fn(),
    },
    "c".repeat(26),
    "General",
  );
  return (
    <AttachmentWindow value={pane}>
      <textarea aria-label="Draft" ref={field} />
      <DraftAttachmentList
        field={field}
        channelId={"c".repeat(26)}
        online
        language="en"
        thread={false}
        files={files}
        notice={null}
        disabled={false}
        remove={async (file) => {
          setFiles((current) => current.filter((item) => item.id !== file.id));
          return true;
        }}
        retry={async () => false}
      />
    </AttachmentWindow>
  );
}

test("removing a recovered file focuses the next enabled action and then the draft field", async () => {
  const view = within(render(<DraftRemovalFixture />).container);
  const remove = view.getByRole("button", { name: "Remove first.zip" });
  remove.focus();
  fireEvent.click(remove);
  const second = view.getByRole("button", { name: "Remove second.zip" });
  await waitFor(() => expect(document.activeElement).toBe(second));
  fireEvent.click(second);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      view.getByRole("textbox", { name: "Draft" }),
    ),
  );
});

test("a restored draft resolves the signed type of an extensionless document", async () => {
  const file = { id: "f".repeat(26), name: "runbook", size: 25 };
  const connection = {
    readPostFiles: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
    observeOriginal: vi.fn(),
    readChannelFile: vi.fn().mockResolvedValue({
      postId: null,
      file: { ...file, mimeType: "text/markdown" },
    }),
    readMessageDocument: vi.fn().mockResolvedValue("# Recovery"),
    saveMessageFile: vi.fn(),
  };
  const view = render(
    <DraftPreviewFixture connection={connection} file={file} />,
  );
  fireEvent.click(
    within(view.container).getByRole("button", { name: "runbook" }),
  );
  await within(document.body).findByRole("heading", { name: "Recovery" });
  expect(connection.readChannelFile).toHaveBeenCalledWith(
    "c".repeat(26),
    file.id,
    expect.any(AbortSignal),
  );
  expect(connection.saveMessageFile).not.toHaveBeenCalled();
});

test("an open restored draft keeps its confirmed document offline and withdraws it after a denied recheck", async () => {
  const file = { id: "f".repeat(26), name: "manual.md", size: 25 };
  let withdraw!: () => void;
  const readMessageDocument = vi
    .fn()
    .mockResolvedValue("# Private instructions");
  const connection = {
    readPostFiles: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn(),
    observeOriginal: vi.fn(),
    readChannelFile: vi
      .fn()
      .mockResolvedValueOnce({
        postId: null,
        file: { ...file, mimeType: "text/markdown" },
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            withdraw = () => resolve(null);
          }),
      ),
    readMessageDocument,
  };
  const fixture = (online: boolean) => (
    <DraftPreviewFixture connection={connection} file={file} online={online} />
  );
  const view = render(fixture(true));
  fireEvent.click(
    within(view.container).getByRole("button", { name: file.name }),
  );
  const modal = within(
    await within(document.body).findByRole("dialog", { name: file.name }),
  );
  const heading = await modal.findByRole("heading", {
    name: "Private instructions",
  });
  const reader = modal.getByRole("region", { name: "File contents" });
  reader.scrollTop = 137;
  view.rerender(fixture(false));
  expect(modal.queryByRole("heading", { name: "Private instructions" })).toBe(
    heading,
  );
  expect(readMessageDocument).toHaveBeenCalledTimes(1);
  view.rerender(fixture(true));
  await waitFor(() =>
    expect(connection.readChannelFile).toHaveBeenCalledTimes(2),
  );
  expect(modal.queryByRole("heading", { name: "Private instructions" })).toBe(
    heading,
  );
  expect(reader.scrollTop).toBe(137);
  await act(async () => withdraw());
  expect(
    within(document.body).queryByRole("dialog", { name: file.name }),
  ).toBeNull();
  view.rerender(fixture(false));
  expect(
    within(document.body).queryByRole("heading", {
      name: "Private instructions",
    }),
  ).toBeNull();
  expect(readMessageDocument).toHaveBeenCalledTimes(1);
  view.unmount();
});

test("a local draft video keeps the same playback position, speed and grant when connectivity changes", async () => {
  const file: DraftFile = {
    id: "local",
    workspace: 9,
    document: { name: "movie.mp4", mimeType: "video/mp4", size: "32000" },
    upload: { kind: "selected" },
  };
  const open = vi.fn(
    async (
      _post: string | null,
      _id: string,
      _mime: string,
      _online: boolean,
      _signal: AbortSignal,
    ) => ({ url: "ummka-video://localhost/draft", local: true }),
  );
  const connection = {
    readPostFiles: vi.fn(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    observeOriginal: vi.fn(),
    openCachedPdf: vi.fn(),
    openMessageVideo: open,
    openDraftPreview: vi.fn().mockResolvedValue({ id: file.id, workspace: 99 }),
  };
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {});
  const fixture = (online: boolean) => (
    <DraftPreviewFixture connection={connection} file={file} online={online} />
  );
  const view = render(fixture(true));
  try {
    fireEvent.click(
      within(view.container).getByRole("button", { name: "movie.mp4" }),
    );
    const player = await within(
      document.body,
    ).findByLabelText<HTMLVideoElement>("movie.mp4", { selector: "video" });
    player.currentTime = 2;
    fireEvent.change(within(document.body).getByLabelText("Playback speed"), {
      target: { value: "1.5" },
    });
    view.rerender(fixture(false));
    view.rerender(fixture(true));
    expect(
      within(document.body).getByLabelText("movie.mp4", { selector: "video" }),
    ).toBe(player);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][4].aborted).toBe(false);
    expect(player.currentTime).toBe(2);
    expect(player.playbackRate).toBe(1.5);
    expect(pause).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    pause.mockRestore();
  }
});
