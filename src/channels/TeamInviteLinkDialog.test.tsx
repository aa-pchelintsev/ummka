import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform.ts";
import * as clipboardPolicy from "../device/clipboard-policy.ts";
import { TeamInviteLinkDialog } from "./TeamInviteLinkDialog.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./workspace-dom.test-utils.ts";

const teamId = "t".repeat(26);
const url = `https://chat.example.test/team/signup_user_complete/?id=${"a".repeat(26)}`;

function deferredLink() {
  let resolve!: (link: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function show(
  initial: {
    allowed?: boolean;
    online?: boolean;
    invalidatedUrls?: ReadonlySet<string>;
    unverifiedUrl?: string;
  } = {},
) {
  const read = vi.fn<WorkspaceConnection["readTeamInviteLink"]>();
  const writeText = vi
    .fn<(value: string) => Promise<void>>()
    .mockResolvedValue();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  vi.spyOn(clipboardPolicy, "readClipboardAllowed").mockResolvedValue(true);
  render(<button type="button">Aurora team menu</button>);
  const opener = screen.getByRole<HTMLButtonElement>("button", {
    name: "Aurora team menu",
  });
  opener.focus();
  const props: ComponentProps<typeof TeamInviteLinkDialog> = {
    account: { readTeamInviteLink: read },
    teamId,
    name: "Aurora",
    language: "en",
    allowed: true,
    online: true,
    opener,
    close: () => view.unmount(),
    sessionIssue: vi.fn(),
    ...initial,
  };
  let view: ReturnType<typeof render>;
  return {
    read,
    writeText,
    opener,
    sessionIssue: props.sessionIssue,
    open() {
      view = render(<TeamInviteLinkDialog {...props} />);
      return within(screen.getByRole("dialog", { name: "Invite people" }));
    },
    update(update: Partial<typeof props>) {
      Object.assign(props, update);
      view.rerender(<TeamInviteLinkDialog {...props} />);
    },
  };
}

function copyButton(dialog: ReturnType<typeof within>) {
  return dialog.getByRole("button", { name: "Copy link" });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
});

test.each([{ invalidatedUrls: new Set([url]) }, { unverifiedUrl: url }])(
  "withholds the previous link when verification rejects it (%s)",
  async (initial) => {
    const { open, read, writeText } = show(initial);
    const replacement = `https://chat.example.test/signup_user_complete/?id=${"b".repeat(26)}`;
    read.mockResolvedValueOnce(url).mockResolvedValueOnce(replacement);
    const dialog = open();
    const retry = await dialog.findByRole("button", { name: "Retry" });
    expect(dialog.queryByText(url)).toBeNull();
    expect(
      dialog.queryByRole("button", { name: /^Copy(?: link)?$/ }),
    ).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await dialog.findByText(replacement);
    fireEvent.click(copyButton(dialog));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledExactlyOnceWith(replacement),
    );
  },
);

test("keeps focus in the dialog while the invitation link reconnects", async () => {
  const { open, read, update } = show();
  read.mockResolvedValue(url);
  const dialog = open();
  const heading = dialog.getByRole("heading", { level: 2 });
  const copy = await dialog.findByRole("button", { name: "Copy link" });
  copy.focus();
  update({ online: false });
  expect(dialog.queryByText(url)).toBeNull();
  expect(document.activeElement).toBe(heading);
  update({ online: true });
  await dialog.findByText(url);
  expect(document.activeElement).toBe(heading);
});

test("offers copying once the signed invitation is available", async () => {
  const { read, open, writeText, opener } = show();
  const pending = deferredLink();
  read.mockReturnValue(pending.promise);
  const dialog = open();
  expect(document.activeElement).toBe(
    dialog.getByRole("heading", { level: 2 }),
  );
  expect(dialog.queryByRole("button", { name: "Copy link" })).toBeNull();
  expect(writeText).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledExactlyOnceWith(teamId, expect.any(AbortSignal));
  pending.resolve(url);
  await dialog.findByText(url);
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(copyButton(dialog));
  await dialog.findByText("Link copied");
  expect(writeText).toHaveBeenCalledExactlyOnceWith(url);
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(document.activeElement).toBe(opener);
  expect(screen.queryByText(url)).toBeNull();
});

test("withholds the loaded link while team access is being verified", async () => {
  const { open, read, update, writeText } = show();
  read.mockResolvedValue(url);
  const dialog = open();
  await dialog.findByText(url);
  update({ accessClosure: true });
  await dialog.findByText("Check team access to see the invitation link.");
  expect(dialog.queryByText(url)).toBeNull();
  expect(dialog.queryByRole("button", { name: "Copy link" })).toBeNull();
  expect(writeText).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledOnce();
  update({ accessClosure: false, invalidatedUrls: new Set([url]) });
  await dialog.findByRole("button", { name: "Retry" });
  expect(dialog.queryByText(url)).toBeNull();
});

test("shares a link generated by another administrator without reading an intermediate link", async () => {
  const latest = `https://chat.example.test/signup_user_complete/?id=${"c".repeat(26)}`;
  const { open, read, writeText } = show({ invalidatedUrls: new Set([url]) });
  read.mockResolvedValueOnce(latest).mockResolvedValueOnce(url);
  const dialog = open();
  await dialog.findByText(latest);
  fireEvent.click(copyButton(dialog));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledExactlyOnceWith(latest),
  );
  fireEvent.click(
    dialog.getByRole("button", { name: isMobile ? "Cancel" : "Close" }),
  );
  const reopened = open();
  await reopened.findByRole("button", { name: "Retry" });
  expect(reopened.queryByText(url)).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});

test("retry re-reads the exact team and a clipboard failure stays in the dialog", async () => {
  const { read, open, writeText } = show();
  const pending = deferredLink();
  read
    .mockRejectedValueOnce(new Error("Offline request"))
    .mockReturnValueOnce(pending.promise);
  writeText.mockRejectedValueOnce(new Error("Clipboard denied"));
  const dialog = open();
  const retry = await dialog.findByRole<HTMLButtonElement>("button", {
    name: "Retry",
  });
  retry.focus();
  fireEvent.click(retry);
  expect(document.activeElement).toBe(
    dialog.getByRole("heading", { level: 2 }),
  );
  expect(dialog.queryByRole("button", { name: "Copy link" })).toBeNull();
  pending.resolve(url);
  await dialog.findByText(url);
  expect(read.mock.calls.map(([requested]) => requested)).toEqual([
    teamId,
    teamId,
  ]);
  const copy = copyButton(dialog);
  fireEvent.click(copy);
  await within(dialog.getByRole("status")).findByText(
    "Couldn’t copy the link.",
  );
  expect(copyButton(dialog)).toBe(copy);
  expect(dialog.getByText(url)).toBeTruthy();
});

test.each([
  { message: "Link copied", denied: false },
  { message: "Couldn’t copy the link.", denied: true },
])(
  "announces the repeated clipboard result $message",
  async ({ message, denied }) => {
    const { read, open, writeText } = show();
    read.mockResolvedValue(url);
    if (denied) writeText.mockRejectedValue(new Error("Clipboard denied"));
    const dialog = open();
    await dialog.findByText(url);
    const copy = copyButton(dialog);
    const status = dialog.getByRole("status");
    fireEvent.click(copy);
    const first = await within(status).findByText(message);
    fireEvent.click(copy);
    await waitFor(() =>
      expect(within(status).getByText(message)).not.toBe(first),
    );
    expect(dialog.getByRole("status")).toBe(status);
    expect(copyButton(dialog)).toBe(copy);
    expect(writeText.mock.calls).toEqual([[url], [url]]);
  },
);

test("drops the former team's reply and clears the current link on loss of permission", async () => {
  const { read, open, update, writeText } = show();
  const old = deferredLink();
  const next = `https://chat.example.test/signup_user_complete/?id=${"b".repeat(26)}`;
  read.mockReturnValueOnce(old.promise).mockResolvedValueOnce(next);
  const dialog = open();
  const oldSignal = read.mock.calls[0]?.[1];
  update({ teamId: "u".repeat(26), name: "Solstice" });
  expect(oldSignal?.aborted).toBe(true);
  await dialog.findByText(next);
  await act(() => {
    old.resolve(url);
  });
  expect(dialog.queryByText(url)).toBeNull();
  update({ allowed: false });
  expect(dialog.queryByText(next)).toBeNull();
  expect(
    dialog.getByText(
      "You don’t have permission to invite people to this team.",
    ),
  ).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "Copy link" })).toBeNull();
  expect(writeText).not.toHaveBeenCalled();
});

test("starts offline without a request, handles an unavailable link and routes a 401 to the session", async () => {
  const { open, read, update, sessionIssue } = show({ online: false });
  read
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 401 })),
    );
  const dialog = open();
  expect(
    dialog.getByText("Connect to the internet to get the invite link."),
  ).toBeTruthy();
  expect(read).not.toHaveBeenCalled();
  update({ online: true });
  await dialog.findByText("This team has no active invite link.");
  update({ teamId: "u".repeat(26) });
  await dialog.findByText(
    "You don’t have permission to invite people to this team.",
  );
  expect(sessionIssue).toHaveBeenCalledExactlyOnceWith("unauthorized");
  expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull();
});
