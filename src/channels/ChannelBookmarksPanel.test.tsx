import { onBackButtonPress } from "@tauri-apps/api/app";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isAndroid } from "../build-platform.ts";
import { pictureFormats } from "../mattermost/picture-formats.ts";
import { AttachmentWindow } from "./attachment-window.ts";
import { ChannelBookmarksPanel } from "./ChannelBookmarksPanel.tsx";
import { createChannelBookmarkWrites } from "./channel-bookmark-writes.ts";
import type { BookmarkReading } from "./channel-list-reading.ts";
import { useAttachmentWindow } from "./PublishedAttachments.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { useWorkspaceBack } from "./use-workspace-back.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./workspace-dom.test-utils.ts";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));

const channel = "c".repeat(26),
  other = "o".repeat(26),
  fileId = "f".repeat(26),
  base = "https://chat.example/mm";
function fixture() {
  const readChannelBookmarks =
    vi.fn<WorkspaceConnection["readChannelBookmarks"]>();
  const account = {
    readChannelBookmarks,
    readMessageDocument: vi.fn().mockResolvedValue("# Runbook contents"),
    createChannelBookmark:
      vi.fn<WorkspaceConnection["createChannelBookmark"]>(),
    updateChannelBookmark:
      vi.fn<WorkspaceConnection["updateChannelBookmark"]>(),
    deleteChannelBookmark:
      vi.fn<WorkspaceConnection["deleteChannelBookmark"]>(),
    readChannelFile: vi.fn<WorkspaceConnection["readChannelFile"]>(),
    readPostFiles: vi.fn<WorkspaceConnection["readPostFiles"]>(),
    observeOriginal: vi.fn<WorkspaceConnection["observeOriginal"]>(),
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    openCachedPdf: vi.fn<WorkspaceConnection["openCachedPdf"]>(),
  };
  const open = vi.fn(),
    sessionIssue = vi.fn(),
    back = vi.fn();
  return {
    account,
    writes: createChannelBookmarkWrites(),
    open,
    sessionIssue,
    back,
    can: vi.fn<
      (
        action: "add" | "edit" | "delete",
        kind?: "link" | "file" | "board",
      ) => boolean
    >(() => false),
  };
}
function Panel({
  ctx: { account, writes, open, sessionIssue, back, can },
  id = channel,
  online = true,
  history,
}: {
  ctx: ReturnType<typeof fixture>;
  id?: string;
  online?: boolean;
  history?: Map<string, BookmarkReading>;
}) {
  const attachment = useAttachmentWindow(
    { connection: account, online, sessionIssue },
    id,
    "# Releases",
  );
  useWorkspaceBack(attachment.backOwner ?? false, back);
  return (
    <PublishedLinkNavigation
      value={{ open: vi.fn(), openBookmark: open, serverUrl: base }}
    >
      <AttachmentWindow value={attachment}>
        <ChannelBookmarksPanel
          key={id}
          account={account}
          writes={writes}
          can={can}
          channelId={id}
          history={history}
          name="# Releases"
          serverUrl={base}
          online={online}
          language="en"
          back={back}
          close={back}
          sessionIssue={sessionIssue}
        />
      </AttachmentWindow>
    </PublishedLinkNavigation>
  );
}
afterEach(cleanup);
test("server ordering, scoped file preview, restricted files and the installation-relative board", async () => {
  const ctx = fixture(),
    { account, open } = ctx;
  const savedFile = {
    id: "f",
    name: "Runbook",
    imageUrl: "https://[fe80::1%25en0]/icon.png",
    destination: {
      kind: "file" as const,
      fileId,
      fileName: "manual.md",
      fileMimeType: "text/markdown",
    },
  };
  account.readChannelBookmarks.mockResolvedValue({
    kind: "available",
    bookmarks: [
      {
        id: "b",
        name: "Planning",
        destination: {
          kind: "board",
          targetId: "d".repeat(26),
          path: "/boards/team/plan",
        },
      },
      savedFile,
      {
        id: "r",
        name: "Restricted",
        destination: {
          kind: "file",
          fileId: "x".repeat(26),
          fileName: null,
          fileMimeType: null,
        },
      },
    ],
  });
  account.readChannelFile.mockResolvedValue({
    file: {
      id: fileId,
      name: "manual.md",
      mimeType: "text/markdown",
      size: 123,
    },
    postId: null,
  });
  render(<Panel ctx={ctx} />);
  const list = within(await screen.findByRole("list"));
  const rows = list.getAllByRole<HTMLButtonElement>("button");
  expect(rows.map((x) => x.querySelector("strong")?.textContent)).toEqual([
    "Planning",
    "Runbook",
    "Restricted",
  ]);
  expect(rows[1].querySelector("img")).toBeNull();
  expect(rows[2].disabled).toBe(true);
  expect(rows[2].textContent).toContain("File unavailable");
  expect(account.readChannelFile).not.toHaveBeenCalled();
  fireEvent.click(rows[1]);
  fireEvent.click(await screen.findByRole("button", { name: "Open file" }));
  const details = within(
    await screen.findByRole("dialog", { name: "manual.md" }),
  );
  await details.findByRole("heading", { name: "Runbook contents" });
  expect(rows[1].textContent).toContain("text/markdown");
  expect(account.readChannelFile).toHaveBeenCalledExactlyOnceWith(
    channel,
    fileId,
    expect.any(AbortSignal),
  );
  if (isAndroid) {
    const listener = vi.mocked(onBackButtonPress).mock.lastCall;
    if (!listener) throw new Error("Missing Android Back listener");
    await act(async () => listener[0]({ canGoBack: false }));
  } else fireEvent.click(details.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog", { name: "manual.md" })).toBeNull();
  expect(ctx.back).not.toHaveBeenCalled();
  fireEvent.click(rows[0]);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open board in browser" }),
  );
  expect(open).toHaveBeenCalledExactlyOnceWith(
    { kind: "board", href: base + "/boards/team/plan" },
    rows[0],
  );
});
test("a bookmark without a supported file action keeps Edit and Delete", async () => {
  const ctx = fixture();
  ctx.account.canReadImagePreviews = false;
  ctx.account.canReadPdf = false;
  ctx.can.mockImplementation(
    (action) => action === "edit" || action === "delete",
  );
  ctx.account.readChannelBookmarks.mockResolvedValue({
    kind: "available",
    bookmarks: [
      {
        id: "b",
        name: "Manual",
        destination: {
          kind: "file",
          fileId,
          fileName: "manual",
          fileMimeType: "application/pdf",
        },
      },
    ],
  });
  render(<Panel ctx={ctx} />);
  fireEvent.click(await screen.findByRole("button", { name: "Manual" }));
  expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open file" })).toBeNull();
  expect(ctx.account.readChannelFile).not.toHaveBeenCalled();
});
test("network retry, license refusal, missing permission and session expiry remain distinct", async () => {
  const ctx = fixture(),
    { account, sessionIssue } = ctx;
  account.readChannelBookmarks
    .mockRejectedValueOnce(new TypeError("network"))
    .mockResolvedValueOnce({ kind: "unlicensed" })
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    )
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 401 })),
    );
  const view = render(<Panel ctx={ctx} online={false} />);
  await screen.findByText("The list will load when the connection returns");
  expect(account.readChannelBookmarks).not.toHaveBeenCalled();
  view.rerender(<Panel ctx={ctx} />);
  await screen.findByText("Couldn’t load the list");
  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  await screen.findByText("This server doesn’t offer channel bookmarks");
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Bookmarks unavailable" }),
  );
  view.rerender(<Panel ctx={ctx} id={other} />);
  await screen.findByText("No access to channel bookmarks");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  view.rerender(<Panel ctx={ctx} />);
  await waitFor(() =>
    expect(sessionIssue).toHaveBeenCalledExactlyOnceWith("unauthorized"),
  );
});
test("switching channels cancels the read and ignores a late list from the previous channel", async () => {
  const ctx = fixture(),
    { account } = ctx;
  type Listing = Awaited<ReturnType<typeof account.readChannelBookmarks>>;
  let resolve!: (list: Listing) => void;
  const pending = new Promise<Listing>((done) => {
    resolve = done;
  });
  account.readChannelBookmarks
    .mockReturnValueOnce(pending)
    .mockResolvedValue({ kind: "available", bookmarks: [] });
  const view = render(<Panel ctx={ctx} />);
  const signal = account.readChannelBookmarks.mock.calls[0][1];
  view.rerender(<Panel ctx={ctx} id={other} />);
  expect(signal?.aborted).toBe(true);
  await screen.findByText("No bookmarks yet");
  await act(async () =>
    resolve({
      kind: "available",
      bookmarks: [
        {
          id: "a",
          name: "Previous private channel",
          destination: { kind: "link", href: base },
        },
      ],
    }),
  );
  expect(screen.queryByText("Previous private channel")).toBeNull();
  expect(screen.getByText("No bookmarks yet")).toBeTruthy();
});

test("creates once, applies a replacement ID, and confirms deletion without reloading the list", async () => {
  const ctx = fixture();
  ctx.can.mockReturnValue(true);
  const link = {
    id: "b".repeat(26),
    name: "Guide",
    destination: { kind: "link" as const, href: "https://example.org/guide" },
  };
  ctx.account.readChannelBookmarks.mockResolvedValue({
    kind: "available",
    bookmarks: [],
  });
  render(<Panel ctx={ctx} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add link" }));
  let dialog = within(screen.getByRole("dialog", { name: "Add link" }));
  fireEvent.change(dialog.getByLabelText("Name"), {
    target: { value: "Guide" },
  });
  fireEvent.change(dialog.getByLabelText("Link address"), {
    target: { value: link.destination.href },
  });
  let finish!: (row: typeof link) => void;
  ctx.account.createChannelBookmark.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const save = dialog.getByRole("button", { name: "Save" });
  expect(save.getAttribute("data-tone")).toBe("primary");
  fireEvent.click(save);
  fireEvent.click(save);
  expect(ctx.account.createChannelBookmark).toHaveBeenCalledTimes(1);
  expect(ctx.account.createChannelBookmark).toHaveBeenCalledWith(
    channel,
    { type: "link", displayName: "Guide", linkUrl: link.destination.href },
    expect.any(AbortSignal),
  );
  await act(async () => finish(link));
  let row = await screen.findByRole("button", { name: "Guide" });
  expect(document.activeElement).toBe(row);
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  dialog = within(screen.getByRole("dialog", { name: "Edit bookmark" }));
  expect(
    (dialog.getByLabelText("Link address") as HTMLInputElement).value,
  ).toBe(link.destination.href);
  fireEvent.change(dialog.getByLabelText("Name"), {
    target: { value: "Updated" },
  });
  const updated = { ...link, id: "n".repeat(26), name: "Updated" };
  ctx.account.updateChannelBookmark.mockResolvedValue({
    updated,
    removedId: link.id,
  });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  row = await screen.findByRole("button", { name: "Updated" });
  expect(ctx.account.updateChannelBookmark).toHaveBeenCalledWith(
    channel,
    link,
    { displayName: "Updated" },
    expect.any(AbortSignal),
  );
  expect(document.activeElement).toBe(row);
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  dialog = within(screen.getByRole("dialog", { name: "Delete bookmark?" }));
  expect(
    dialog.getByText("Updated").closest("[data-confirmation]"),
  ).toBeTruthy();
  expect(
    dialog.getByRole("button", { name: "Delete" }).getAttribute("data-tone"),
  ).toBe("danger");
  expect(document.activeElement).toBe(
    dialog.getByRole("button", { name: "Cancel" }),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(ctx.account.deleteChannelBookmark).not.toHaveBeenCalled();
  const restoredMenu = within(screen.getByRole("dialog", { name: "Updated" }));
  expect(document.activeElement).toBe(
    restoredMenu.getByRole("button", { name: "Delete" }),
  );
  fireEvent.click(restoredMenu.getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(row);
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  ctx.account.deleteChannelBookmark.mockResolvedValue(updated.id);
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Delete bookmark?" })).getByRole(
      "button",
      { name: "Delete" },
    ),
  );
  await screen.findByText("No bookmarks yet");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Add link" }),
  );
  expect(ctx.account.deleteChannelBookmark).toHaveBeenCalledWith(
    channel,
    updated,
    expect.any(AbortSignal),
  );
  expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(1);
});

test("keeps an uncertain creation visible and refreshes before another attempt", async () => {
  const ctx = fixture();
  ctx.can.mockReturnValue(true);
  ctx.account.readChannelBookmarks.mockResolvedValue({
    kind: "available",
    bookmarks: [],
  });
  ctx.account.createChannelBookmark.mockRejectedValue(new TypeError("network"));
  render(<Panel ctx={ctx} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add link" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add link" }));
  fireEvent.change(dialog.getByLabelText("Name"), {
    target: { value: "Draft" },
  });
  fireEvent.change(dialog.getByLabelText("Link address"), {
    target: { value: "https://example.org/" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await dialog.findByRole("alert");
  expect((dialog.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Draft",
  );
  expect(
    (dialog.getByRole("button", { name: "Save" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(2),
  );
  expect(ctx.account.createChannelBookmark).toHaveBeenCalledTimes(1);
});

test("renames a link without revalidating or writing its unchanged Unicode address", async () => {
  const ctx = fixture();
  ctx.can.mockImplementation((action) => action === "edit");
  const href = `https://example.org/${"я".repeat(180)}`;
  const bookmark = {
    id: "g".repeat(26),
    name: "Guide",
    destination: { kind: "link", href } as const,
  };
  ctx.account.readChannelBookmarks.mockResolvedValue({
    kind: "available",
    bookmarks: [bookmark],
  });
  const updated = { ...bookmark, name: "Updated guide" };
  ctx.account.updateChannelBookmark.mockResolvedValue({
    updated,
    removedId: null,
  });
  render(<Panel ctx={ctx} />);
  fireEvent.click(await screen.findByRole("button", { name: "Guide" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const editor = within(screen.getByRole("dialog", { name: "Edit bookmark" }));
  expect(
    (editor.getByLabelText("Link address") as HTMLInputElement).value,
  ).toBe(href);
  fireEvent.change(editor.getByLabelText("Name"), {
    target: { value: updated.name },
  });
  fireEvent.click(editor.getByRole("button", { name: "Save" }));
  const row = await screen.findByRole("button", { name: updated.name });
  expect(ctx.account.updateChannelBookmark).toHaveBeenCalledExactlyOnceWith(
    channel,
    bookmark,
    { displayName: updated.name },
    expect.any(AbortSignal),
  );
  expect(document.activeElement).toBe(row);
  expect(screen.queryByRole("dialog", { name: "Edit bookmark" })).toBeNull();
});

test("a permitted file rename stays available when the file itself is restricted", async () => {
  const ctx = fixture();
  ctx.can.mockImplementation((action: string) => action === "edit");
  const hidden = {
    id: "b".repeat(26),
    name: "Plan",
    destination: {
      kind: "file" as const,
      fileId,
      fileName: null,
      fileMimeType: null,
    },
  };
  ctx.account.readChannelBookmarks.mockResolvedValue({
    kind: "available",
    bookmarks: [hidden],
  });
  render(<Panel ctx={ctx} />);
  fireEvent.click(await screen.findByRole("button", { name: "Plan" }));
  expect(screen.queryByRole("button", { name: "Open file" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const dialog = within(screen.getByRole("dialog", { name: "Edit bookmark" }));
  expect(dialog.queryByLabelText("Link address")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  expect(ctx.account.updateChannelBookmark).not.toHaveBeenCalled();
  const row = screen.getByRole("button", { name: "Plan" });
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const reopened = screen.getByRole("dialog", { name: "Edit bookmark" });
  fireEvent.click(reopened, { clientX: 0, clientY: 0 });
  expect(reopened.hasAttribute("open")).toBe(true);
  const backdrop = { clientX: 900, clientY: 900, isPrimary: true, detail: 1 };
  fireEvent.pointerDown(reopened, backdrop);
  fireEvent.pointerUp(reopened, backdrop);
  fireEvent.click(reopened, backdrop);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(row);
  expect(ctx.account.updateChannelBookmark).not.toHaveBeenCalled();
});

test.each(["saved", "uncertain"] as const)(
  "closing an in-flight editor waits for its %s outcome before allowing another write",
  async (outcome) => {
    const ctx = fixture();
    ctx.can.mockReturnValue(true);
    const link = {
      id: "x".repeat(26),
      name: "Style guide",
      destination: { kind: "link" as const, href: "https://example.org/guide" },
    };
    ctx.account.readChannelBookmarks
      .mockResolvedValueOnce({ kind: "available", bookmarks: [] })
      .mockResolvedValue({ kind: "available", bookmarks: [link] });
    let finish!: () => void;
    ctx.account.createChannelBookmark.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = () =>
            outcome === "saved"
              ? resolve(link)
              : reject(new Error("disconnected"));
        }),
    );
    render(<Panel ctx={ctx} />);
    const add = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Add link",
    });
    fireEvent.click(add);
    const dialog = within(screen.getByRole("dialog", { name: "Add link" }));
    fireEvent.change(dialog.getByLabelText("Name"), {
      target: { value: link.name },
    });
    fireEvent.change(dialog.getByLabelText("Link address"), {
      target: { value: link.destination.href },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await screen.findByText("Saving bookmark…");
    expect(add.disabled).toBe(true);
    expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(1);
    expect(ctx.account.createChannelBookmark.mock.calls[0][2]?.aborted).toBe(
      false,
    );
    const heading = screen.getByRole("heading", { name: "Channel bookmarks" });
    expect(document.activeElement).toBe(heading);
    await act(async () => finish());
    await screen.findByRole("button", { name: link.name });
    expect(screen.queryByText("Saving bookmark…")).toBeNull();
    expect(document.activeElement).toBe(heading);
    expect(ctx.account.createChannelBookmark).toHaveBeenCalledTimes(1);
    expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(
      outcome === "saved" ? 1 : 2,
    );
  },
);

test("keeps the draft during an outage and only reads on reconnect after an uncertain write", async () => {
  const ctx = fixture();
  ctx.can.mockReturnValue(true);
  const original = {
    id: "x".repeat(26),
    name: "Deployment guide",
    destination: { kind: "link" as const, href: "https://example.org/deploy" },
  };
  ctx.account.readChannelBookmarks
    .mockResolvedValueOnce({ kind: "available", bookmarks: [] })
    .mockResolvedValue({ kind: "available", bookmarks: [original] });
  let reject!: (error: Error) => void;
  ctx.account.createChannelBookmark.mockImplementationOnce(
    () =>
      new Promise((_, rejectWrite) => {
        reject = rejectWrite;
      }),
  );
  const panel = render(<Panel ctx={ctx} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add link" }));
  let dialog = within(screen.getByRole("dialog", { name: "Add link" }));
  fireEvent.change(dialog.getByLabelText("Name"), {
    target: { value: original.name },
  });
  fireEvent.change(dialog.getByLabelText("Link address"), {
    target: { value: original.destination.href },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));

  panel.rerender(<Panel ctx={ctx} online={false} />);
  dialog = within(screen.getByRole("dialog", { name: "Add link" }));
  expect(ctx.account.createChannelBookmark.mock.calls[0][2]?.aborted).toBe(
    false,
  );
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled,
  ).toBe(true);
  await act(async () => reject(new Error("Connection lost")));
  await dialog.findByRole("alert");
  expect(dialog.getByLabelText<HTMLInputElement>("Name").value).toBe(
    original.name,
  );
  expect(dialog.getByLabelText<HTMLInputElement>("Link address").value).toBe(
    original.destination.href,
  );
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(1);
  await screen.findByText("The list will load when the connection returns");

  panel.rerender(<Panel ctx={ctx} />);
  await screen.findByRole("button", { name: original.name });
  expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(2);
  expect(ctx.account.createChannelBookmark).toHaveBeenCalledTimes(1);
});

test("a late confirmation from another channel does not update the current bookmarks or move focus", async () => {
  const ctx = fixture();
  ctx.can.mockReturnValue(true);
  const original = {
    id: "x".repeat(26),
    name: "Old channel guide",
    destination: { kind: "link" as const, href: "https://example.org/guide" },
  };
  const current = {
    ...original,
    id: "b".repeat(26),
    name: "New channel guide",
  };
  ctx.account.readChannelBookmarks.mockImplementation(async (id) => ({
    kind: "available",
    bookmarks: id === channel ? [] : [current],
  }));
  let finish!: (bookmark: typeof original) => void;
  ctx.account.createChannelBookmark.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const panel = render(<Panel ctx={ctx} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add link" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add link" }));
  fireEvent.change(dialog.getByLabelText("Name"), {
    target: { value: original.name },
  });
  fireEvent.change(dialog.getByLabelText("Link address"), {
    target: { value: original.destination.href },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  panel.rerender(<Panel ctx={ctx} id={other} />);
  const row = await screen.findByRole("button", { name: current.name });
  row.focus();
  expect(ctx.account.createChannelBookmark.mock.calls[0][2]?.aborted).toBe(
    false,
  );
  await act(async () => finish(original));
  expect(screen.queryByRole("button", { name: original.name })).toBeNull();
  expect(document.activeElement).toBe(row);
  expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(2);
});

test("after deleting a bookmark, focus advances past rows without any available action", async () => {
  const ctx = fixture();
  ctx.can.mockImplementation(
    (action, kind) => action === "delete" && kind === "link",
  );
  const first = {
    id: "x".repeat(26),
    name: "First link",
    destination: { kind: "link" as const, href: "https://example.org/guide" },
  };
  const hidden = {
    id: "f".repeat(26),
    name: "Restricted file",
    destination: {
      kind: "file" as const,
      fileId,
      fileName: null,
      fileMimeType: null,
    },
  };
  const last = { ...first, id: "b".repeat(26), name: "Last link" };
  ctx.account.readChannelBookmarks.mockResolvedValue({
    kind: "available",
    bookmarks: [first, hidden, last],
  });
  ctx.account.deleteChannelBookmark.mockResolvedValue(first.id);
  render(<Panel ctx={ctx} />);
  fireEvent.click(await screen.findByRole("button", { name: first.name }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Delete bookmark?" })).getByRole(
      "button",
      { name: "Delete" },
    ),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: first.name })).toBeNull(),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: last.name }),
  );
  expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(1);
});

const editableLink = {
  id: "a".repeat(26),
  name: "Runbook link",
  destination: { kind: "link" as const, href: "https://example.org/runbook" },
};
const nextLink = { ...editableLink, id: "b".repeat(26), name: "Next link" };

function heldBookmarkResult<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  return { promise, resolve, reject };
}

test("frozen review keeps a submitted edit pending when only edit permission is revoked", async () => {
  const ctx = fixture();
  ctx.can.mockReturnValue(true);
  const updated = { ...editableLink, name: "Confirmed rename" };
  const request = heldBookmarkResult<{
    updated: typeof updated;
    removedId: string | null;
  }>();
  let serverRows = [editableLink];
  ctx.account.readChannelBookmarks.mockImplementation(async () => ({
    kind: "available",
    bookmarks: serverRows,
  }));
  ctx.account.updateChannelBookmark.mockReturnValue(request.promise);

  const view = render(<Panel ctx={ctx} />);
  fireEvent.click(
    await screen.findByRole("button", { name: editableLink.name }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const editor = within(screen.getByRole("dialog", { name: "Edit bookmark" }));
  fireEvent.change(editor.getByLabelText("Name"), {
    target: { value: updated.name },
  });
  fireEvent.click(editor.getByRole("button", { name: "Save" }));
  expect(ctx.account.updateChannelBookmark).toHaveBeenCalledTimes(1);

  ctx.can.mockImplementation((action) => action !== "edit");
  view.rerender(<Panel ctx={ctx} />);
  expect(screen.queryByRole("dialog", { name: "Edit bookmark" })).toBeNull();
  const add = screen.getByRole<HTMLButtonElement>("button", {
    name: "Add link",
  });
  const secondWriteBlocked = add.disabled;

  serverRows = [updated];
  await act(async () => request.resolve({ updated, removedId: null }));
  expect({
    secondWriteBlocked,
    confirmationVisible:
      screen.queryByRole("button", { name: updated.name }) !== null,
    mayAddAfterConfirmation: !add.disabled,
  }).toEqual({
    secondWriteBlocked: true,
    confirmationVisible: true,
    mayAddAfterConfirmation: true,
  });
});

test.each(["delete", "replace"] as const)(
  "frozen review preserves active row context after a dismissed editor confirms %s",
  async (change) => {
    const ctx = fixture();
    ctx.can.mockReturnValue(true);
    const updated = {
      ...editableLink,
      id: "r".repeat(26),
      name: "Replacement",
    };
    const edit = heldBookmarkResult<{
      updated: typeof updated;
      removedId: string | null;
    }>();
    const remove = heldBookmarkResult<string>();
    ctx.account.readChannelBookmarks.mockResolvedValue({
      kind: "available",
      bookmarks: [editableLink, nextLink],
    });
    ctx.account.updateChannelBookmark.mockReturnValue(edit.promise);
    ctx.account.deleteChannelBookmark.mockReturnValue(remove.promise);

    render(<Panel ctx={ctx} />);
    const original = await screen.findByRole("button", {
      name: editableLink.name,
    });
    fireEvent.click(original);
    fireEvent.click(
      screen.getByRole("button", {
        name: change === "delete" ? "Delete" : "Edit",
      }),
    );
    const editor = within(
      screen.getByRole("dialog", {
        name: change === "delete" ? "Delete bookmark?" : "Edit bookmark",
      }),
    );
    if (change === "replace") {
      fireEvent.change(editor.getByLabelText("Name"), {
        target: { value: updated.name },
      });
    }
    fireEvent.click(
      editor.getByRole("button", {
        name: change === "delete" ? "Delete" : "Save",
      }),
    );
    fireEvent.click(editor.getByRole("button", { name: "Close" }));
    await screen.findByText("Saving bookmark…");
    original.focus();
    expect(document.activeElement === original).toBe(true);

    const expected = change === "delete" ? nextLink : updated;
    await act(async () => {
      if (change === "delete") remove.resolve(editableLink.id);
      else edit.resolve({ updated, removedId: editableLink.id });
    });
    expect(
      screen.queryByRole("button", { name: editableLink.name }),
    ).toBeNull();
    expect(
      screen
        .getByRole("button", { name: expected.name })
        .getAttribute("data-bookmark-id"),
    ).toBe(expected.id);
    expect({
      tag: document.activeElement?.tagName,
      bookmark: document.activeElement?.getAttribute("data-bookmark-id"),
    }).toEqual({ tag: "BUTTON", bookmark: expected.id });
  },
);

test("frozen review restores the same focused row after an uncertain background write reloads the list", async () => {
  const ctx = fixture();
  ctx.can.mockReturnValue(true);
  const request = heldBookmarkResult<string>();
  ctx.account.readChannelBookmarks
    .mockResolvedValueOnce({
      kind: "available",
      bookmarks: [editableLink, nextLink],
    })
    .mockResolvedValue({ kind: "available", bookmarks: [nextLink] });
  ctx.account.deleteChannelBookmark.mockReturnValue(request.promise);
  render(<Panel ctx={ctx} />);
  fireEvent.click(
    await screen.findByRole("button", { name: editableLink.name }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const editor = within(
    screen.getByRole("dialog", { name: "Delete bookmark?" }),
  );
  fireEvent.click(editor.getByRole("button", { name: "Delete" }));
  fireEvent.click(editor.getByRole("button", { name: "Close" }));
  await screen.findByText("Saving bookmark…");
  const next = screen.getByRole("button", { name: nextLink.name });
  next.focus();
  expect(document.activeElement === next).toBe(true);

  await act(async () =>
    request.reject(new TypeError("Connection lost after sending")),
  );
  await waitFor(() =>
    expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(2),
  );
  await screen.findByRole("button", { name: nextLink.name });
  expect(screen.queryByRole("button", { name: editableLink.name })).toBeNull();
  expect({
    tag: document.activeElement?.tagName,
    bookmark: document.activeElement?.getAttribute("data-bookmark-id"),
  }).toEqual({ tag: "BUTTON", bookmark: nextLink.id });
});

test("frozen review dismisses the action dialog when a restricted file loses all available actions", async () => {
  const ctx = fixture();
  ctx.can.mockReturnValue(true);
  const restricted = {
    id: "q".repeat(26),
    name: "Restricted file",
    destination: {
      kind: "file" as const,
      fileId,
      fileName: null,
      fileMimeType: null,
    },
  };
  ctx.account.readChannelBookmarks.mockResolvedValue({
    kind: "available",
    bookmarks: [restricted],
  });
  const view = render(<Panel ctx={ctx} />);
  const row = await screen.findByRole<HTMLButtonElement>("button", {
    name: restricted.name,
  });
  fireEvent.click(row);
  const edit = screen.getByRole("button", { name: "Edit" });
  expect(document.activeElement === edit).toBe(true);

  ctx.can.mockImplementation((action) => action === "add");
  view.rerender(<Panel ctx={ctx} />);
  expect(row.disabled).toBe(true);
  expect(screen.queryByRole("dialog", { name: restricted.name }) === null).toBe(
    true,
  );
});

test("an action menu moves focus when one permission is lost", async () => {
  const ctx = fixture();
  ctx.can.mockReturnValue(true);
  ctx.account.readChannelBookmarks.mockResolvedValue({
    kind: "available",
    bookmarks: [editableLink],
  });
  const view = render(<Panel ctx={ctx} />);
  fireEvent.click(
    await screen.findByRole("button", { name: editableLink.name }),
  );
  const menu = within(screen.getByRole("dialog", { name: editableLink.name }));
  menu.getByRole("button", { name: "Edit" }).focus();
  ctx.can.mockImplementation((action) => action !== "edit");
  view.rerender(<Panel ctx={ctx} />);
  expect(menu.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(document.activeElement).toBe(
    menu.getByRole("button", { name: "Open link" }),
  );
});

test("a revoked edit with a lost response holds writes until a fresh list returns", async () => {
  const ctx = fixture();
  ctx.can.mockReturnValue(true);
  const request =
    heldBookmarkResult<
      Awaited<ReturnType<WorkspaceConnection["updateChannelBookmark"]>>
    >();
  const refresh =
    heldBookmarkResult<
      Awaited<ReturnType<WorkspaceConnection["readChannelBookmarks"]>>
    >();
  ctx.account.readChannelBookmarks
    .mockResolvedValueOnce({
      kind: "available",
      bookmarks: [editableLink],
    })
    .mockReturnValueOnce(refresh.promise);
  ctx.account.updateChannelBookmark.mockReturnValue(request.promise);
  const view = render(<Panel ctx={ctx} />);
  fireEvent.click(
    await screen.findByRole("button", { name: editableLink.name }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const editor = within(screen.getByRole("dialog", { name: "Edit bookmark" }));
  const updated = { ...editableLink, name: "Confirmed later" };
  fireEvent.change(editor.getByLabelText("Name"), {
    target: { value: updated.name },
  });
  fireEvent.click(editor.getByRole("button", { name: "Save" }));

  ctx.can.mockImplementation((action) => action !== "edit");
  view.rerender(<Panel ctx={ctx} />);
  await screen.findByText("Saving bookmark…");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Add link" })
      .disabled,
  ).toBe(true);
  await act(async () => request.reject(new TypeError("Response lost")));
  expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: editableLink.name })).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Add link" })
      .disabled,
  ).toBe(true);
  expect(ctx.account.updateChannelBookmark).toHaveBeenCalledTimes(1);
  await act(async () =>
    refresh.resolve({ kind: "available", bookmarks: [updated] }),
  );
  expect(screen.getByRole("button", { name: updated.name })).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Add link" })
      .disabled,
  ).toBe(false);
});

test("dismissing a submitted editor offline hides the list without applying its late confirmation", async () => {
  const ctx = fixture();
  ctx.can.mockReturnValue(true);
  const result = heldBookmarkResult<typeof nextLink>();
  ctx.account.readChannelBookmarks.mockResolvedValue({
    kind: "available",
    bookmarks: [editableLink],
  });
  ctx.account.createChannelBookmark.mockReturnValue(result.promise);
  const app = render(<Panel ctx={ctx} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add link" }));
  const editor = within(screen.getByRole("dialog", { name: "Add link" }));
  fireEvent.change(editor.getByLabelText("Name"), {
    target: { value: nextLink.name },
  });
  fireEvent.change(editor.getByLabelText("Link address"), {
    target: { value: nextLink.destination.href },
  });
  fireEvent.click(editor.getByRole("button", { name: "Save" }));
  app.rerender(<Panel ctx={ctx} online={false} />);
  fireEvent.click(editor.getByRole("button", { name: "Close" }));
  await screen.findByRole("heading", { name: "No connection" });
  expect(screen.queryByRole("button", { name: editableLink.name })).toBeNull();
  await act(async () => result.resolve(nextLink));
  expect(screen.queryByRole("button", { name: nextLink.name })).toBeNull();
  expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(1);
});

test.each(["confirmed", "uncertain"] as const)(
  "blocks another write until a reopened channel list reconciles an %s result",
  async (outcome) => {
    const ctx = fixture();
    ctx.can.mockReturnValue(true);
    const operation = heldBookmarkResult<typeof nextLink>();
    const reread =
      heldBookmarkResult<
        Awaited<ReturnType<WorkspaceConnection["readChannelBookmarks"]>>
      >();
    ctx.account.readChannelBookmarks
      .mockResolvedValueOnce({ kind: "available", bookmarks: [editableLink] })
      .mockResolvedValueOnce({ kind: "available", bookmarks: [editableLink] })
      .mockReturnValueOnce(reread.promise);
    ctx.account.createChannelBookmark.mockReturnValue(operation.promise);

    const app = render(<Panel ctx={ctx} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add link" }));
    const editor = within(screen.getByRole("dialog", { name: "Add link" }));
    fireEvent.change(editor.getByLabelText("Name"), {
      target: { value: nextLink.name },
    });
    fireEvent.change(editor.getByLabelText("Link address"), {
      target: { value: nextLink.destination.href },
    });
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    fireEvent.click(editor.getByRole("button", { name: "Close" }));
    app.rerender(<></>);
    expect(ctx.account.createChannelBookmark.mock.calls[0][2]?.aborted).toBe(
      false,
    );

    app.rerender(<Panel ctx={ctx} />);
    const add = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Add link",
    });
    expect(add.disabled).toBe(true);
    await screen.findByText("Saving bookmark…");
    fireEvent.click(add);
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => {
      if (outcome === "confirmed") operation.resolve(nextLink);
      else operation.reject(new TypeError("lost response"));
    });
    expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(3);
    expect(add.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: nextLink.name })).toBeNull();

    await act(async () =>
      reread.resolve({ kind: "available", bookmarks: [nextLink] }),
    );
    await screen.findByRole("button", { name: nextLink.name });
    expect(add.disabled).toBe(false);
    expect(ctx.account.createChannelBookmark).toHaveBeenCalledTimes(1);
  },
);

async function submitRename(name: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: editableLink.name }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const editor = within(screen.getByRole("dialog", { name: "Edit bookmark" }));
  fireEvent.change(editor.getByLabelText("Name"), { target: { value: name } });
  fireEvent.click(editor.getByRole("button", { name: "Save" }));
  fireEvent.click(editor.getByRole("button", { name: "Close" }));
}

test.each(["confirmed", "denied"] as const)(
  "keeps a manual retry when returning after a failed rename check, then handles %s access",
  async (outcome) => {
    const ctx = fixture();
    const history = new Map<string, BookmarkReading>();
    ctx.can.mockReturnValue(true);
    const renamed = { ...editableLink, name: "Renamed runbook" };
    const operation =
      heldBookmarkResult<
        Awaited<ReturnType<WorkspaceConnection["updateChannelBookmark"]>>
      >();
    type Listing = Awaited<
      ReturnType<WorkspaceConnection["readChannelBookmarks"]>
    >;
    const check = heldBookmarkResult<Listing>();
    const retry = heldBookmarkResult<Listing>();
    ctx.account.readChannelBookmarks
      .mockResolvedValueOnce({ kind: "available", bookmarks: [editableLink] })
      .mockReturnValueOnce(check.promise)
      .mockReturnValue(retry.promise);
    ctx.account.updateChannelBookmark.mockReturnValue(operation.promise);
    const panel = <Panel ctx={ctx} history={history} />;
    const app = render(panel);
    const button = (name: string) =>
      screen.getByRole<HTMLButtonElement>("button", { name });
    await submitRename(renamed.name);
    app.rerender(null);
    app.rerender(panel);
    await screen.findByText("Saving bookmark…");
    expect(button("Add link").disabled).toBe(true);
    expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(1);

    await act(async () => operation.reject(new TypeError("Response lost")));
    await screen.findByText("Updating bookmarks…", {}, { timeout: 2000 });
    expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(2);
    await act(async () => check.reject(new TypeError("Read incomplete")));
    await screen.findByText("Update failed: no response");

    app.rerender(null);
    app.rerender(panel);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Channel bookmarks" }),
    );
    expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(2);
    expect(button("Add link").disabled).toBe(true);
    fireEvent.click(button(editableLink.name));
    const menu = within(
      screen.getByRole("dialog", { name: editableLink.name }),
    );
    expect(menu.getByRole("button", { name: "Open link" })).toBeTruthy();
    expect(menu.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(menu.queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.click(menu.getByRole("button", { name: "Close" }));
    fireEvent.click(button("Try again"));
    expect(document.activeElement).toBe(button("Trying again…"));
    expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(3);
    expect(ctx.account.updateChannelBookmark).toHaveBeenCalledTimes(1);
    expect(button("Add link").disabled).toBe(true);

    if (outcome === "denied") {
      await act(async () =>
        retry.reject(new ResponseError(new Response(null, { status: 403 }))),
      );
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "No access to channel bookmarks" }),
      );
      expect(screen.queryByRole("list")).toBeNull();
      expect(history.has(channel)).toBe(false);
    } else {
      await act(async () =>
        retry.resolve({ kind: "available", bookmarks: [renamed] }),
      );
      expect(document.activeElement).toBe(button(renamed.name));
      expect(button("Add link").disabled).toBe(false);
      expect(
        screen.getAllByRole("button", { name: renamed.name }),
      ).toHaveLength(1);
    }
  },
);

test.each(["sending", "checking"] as const)(
  "reconciles a rename after closing the whole panel while %s",
  async (phase) => {
    const ctx = fixture();
    ctx.can.mockReturnValue(true);
    const history = new Map<string, BookmarkReading>();
    const renamed = { ...editableLink, name: "Renamed runbook" };
    const operation =
      heldBookmarkResult<
        Awaited<ReturnType<WorkspaceConnection["updateChannelBookmark"]>>
      >();
    type Listing = Awaited<
      ReturnType<WorkspaceConnection["readChannelBookmarks"]>
    >;
    const interrupted = heldBookmarkResult<Listing>(),
      current = heldBookmarkResult<Listing>();
    const { readChannelBookmarks, updateChannelBookmark } = ctx.account;
    readChannelBookmarks.mockResolvedValueOnce({
      kind: "available",
      bookmarks: [editableLink],
    });
    if (phase === "checking")
      readChannelBookmarks.mockReturnValueOnce(interrupted.promise);
    readChannelBookmarks.mockReturnValueOnce(current.promise);
    updateChannelBookmark.mockReturnValue(operation.promise);
    const panel = <Panel ctx={ctx} history={history} />;
    const app = render(panel);
    await submitRename(renamed.name);
    if (phase === "checking") {
      await act(async () => operation.reject(new TypeError("Response lost")));
      expect(readChannelBookmarks).toHaveBeenCalledTimes(2);
      app.rerender(null);
      expect(readChannelBookmarks.mock.calls[1][1]?.aborted).toBe(true);
    } else {
      app.rerender(null);
      await act(async () => operation.reject(new TypeError("Response lost")));
      expect(readChannelBookmarks).toHaveBeenCalledTimes(1);
    }

    const reads = readChannelBookmarks.mock.calls.length;
    app.rerender(panel);
    if (phase === "checking") {
      await act(async () => interrupted.reject(new TypeError("Late failure")));
    }
    await screen.findByText("Updating bookmarks…", {}, { timeout: 2000 });
    expect(readChannelBookmarks).toHaveBeenCalledTimes(reads + 1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    const add = screen.getByRole<HTMLButtonElement>("button", {
      name: "Add link",
    });
    expect(add.disabled).toBe(true);
    await act(async () =>
      current.resolve({ kind: "available", bookmarks: [renamed] }),
    );
    expect(add.disabled).toBe(false);
    expect(screen.getByRole("button", { name: renamed.name })).toBeTruthy();
    expect(updateChannelBookmark).toHaveBeenCalledTimes(1);
  },
);

test("ordinary warm bookmark refresh retries automatically at the next open", async () => {
  const ctx = fixture();
  const history = new Map<string, BookmarkReading>();
  const check =
    heldBookmarkResult<
      Awaited<ReturnType<WorkspaceConnection["readChannelBookmarks"]>>
    >();
  ctx.account.readChannelBookmarks
    .mockResolvedValue({ kind: "available", bookmarks: [editableLink] })
    .mockResolvedValueOnce({ kind: "available", bookmarks: [editableLink] })
    .mockReturnValueOnce(check.promise);
  const panel = <Panel ctx={ctx} history={history} />;
  const app = render(panel);
  await screen.findByRole("button", { name: editableLink.name });
  app.rerender(null);
  app.rerender(panel);
  await screen.findByText("Updating the list…", {}, { timeout: 2000 });
  await act(async () => check.reject(new TypeError("Read incomplete")));
  await screen.findByText("Update failed: no response");
  expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(2);
  app.rerender(null);
  app.rerender(panel);
  expect(ctx.account.readChannelBookmarks).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  await screen.findByText("Bookmarks updated");
});
