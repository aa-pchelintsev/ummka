import {
  type Connection,
  deferred,
  handleEscape,
  inboxRow,
  mount,
  rowActions,
  savingMenu,
  unreadInbox,
} from "./workspace-thread-mount.test-utils.tsx";

// Import the workspace fixture first so its native mocks are installed before Tauri loads.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isAndroid } from "../build-platform.ts";
import * as clipboardPolicy from "../device/clipboard-policy.ts";
import type { PendingPost } from "../mattermost/account-delivery.ts";
import { fixtureClipboard } from "./workspace-dom.test-utils.ts";
import {
  general,
  reply,
  root,
  secondRoot,
  userId,
} from "./workspace-thread.test-utils.ts";

const pendingCopyPost: PendingPost = {
  pendingId: "local-device-id",
  channelId: general,
  rootId: null,
  sequence: 1,
  createdAt: 300,
  previousLogin: true,
  attempt: 1,
  refusal: null,
  confirmedPostId: null,
  message: "Previous local attempt",
  files: [],
};

function holdClipboardRead() {
  let resolve!: (allowed: boolean) => void;
  vi.mocked(clipboardPolicy.readClipboardAllowed).mockReturnValueOnce(
    new Promise((complete) => {
      resolve = complete;
    }),
  );
  return resolve;
}

test("copies each published message's own permalink in Channels and in a thread, and returns keyboard focus", async () => {
  const write = fixtureClipboard();
  const account = mount(true);
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "Keep this draft" } });
  const rootActions = await rowActions(root.message);
  fireEvent.click(rootActions);
  const menu = screen.getByRole("dialog", { name: "Message actions" });
  const copy = within(menu).getByRole("button", { name: "Copy link" });
  expect(document.activeElement).toBe(
    within(menu).getByRole("button", { name: "Reply in thread" }),
  );
  fireEvent.click(copy);
  await screen.findByText("Message link copied.");
  expect(write.mock.calls).toEqual([
    [`https://chat.example.test/team/chat/winter/pl/${root.id}`],
  ]);
  expect(document.activeElement).toBe(rootActions);
  fireEvent.click(screen.getByRole("button", { name: /Open thread, 1 reply/ }));
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const replyActions = await rowActions(reply.message, thread);
  fireEvent.click(replyActions);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(replyActions));
  write.mockRejectedValueOnce(Error("Clipboard denied"));
  fireEvent.click(replyActions);
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByText("Couldn’t copy the link.");
  expect(document.activeElement).toBe(replyActions);
  fireEvent.click(replyActions);
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByText("Message link copied.");
  expect(write.mock.calls.slice(1)).toEqual(
    Array(2).fill([
      `https://chat.example.test/team/chat/winter/pl/${reply.id}`,
    ]),
  );
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  expect(draft.value).toBe("Keep this draft");
});

test.runIf(isAndroid)(
  "reads the device again for an explicit Android copy",
  async () => {
    const write = fixtureClipboard();
    vi.mocked(clipboardPolicy.readClipboardAllowed).mockResolvedValueOnce(
      false,
    );
    mount(true);
    fireEvent.click(await rowActions(root.message));
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await screen.findByText("Couldn’t copy the link.");
    expect(write).not.toHaveBeenCalled();
  },
);

test.runIf(isAndroid)(
  "a late policy read cannot resume a copy from an earlier visit",
  async () => {
    const write = fixtureClipboard();
    const allow = holdClipboardRead();
    mount(true);
    const origin = await rowActions(root.message);
    fireEvent.click(origin);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    fireEvent.click(screen.getByRole("button", { name: "Reply in thread" }));
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    fireEvent.click(
      within(thread).getByRole("button", { name: "Close thread" }),
    );
    expect(origin.isConnected).toBe(true);
    await act(async () => allow(true));
    expect(write).not.toHaveBeenCalled();
    expect(screen.queryByText("Message link copied.")).toBeNull();
  },
);

test.skipIf(isAndroid)(
  "outgoing and published clipboard actions share one workspace notice",
  async () => {
    const write = fixtureClipboard();
    mount(true, true, { pending: pendingCopyPost });
    fireEvent.click(await screen.findByRole("button", { name: "Copy text" }));
    await screen.findByText("Text copied.");
    const open = await rowActions(root.message);
    fireEvent.click(open);
    fireEvent.click(
      (await savingMenu()).getByRole("button", { name: "Copy link" }),
    );
    await screen.findByText("Message link copied.");
    expect(
      document.querySelectorAll('.workspace-feedback[data-shown="true"]'),
    ).toHaveLength(1);
    write.mockRejectedValueOnce(new Error("clipboard"));
    fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
    await screen.findByText("Couldn’t copy the text.");
    fireEvent.click(open);
    fireEvent.click(
      (await savingMenu()).getByRole("button", { name: "Copy link" }),
    );
    const success = await screen.findByText("Message link copied.");
    expect(success.closest(".workspace-announcement")).toBeTruthy();
    expect(
      screen
        .getByText("Couldn’t copy the text.")
        .closest('.workspace-feedback[data-shown="true"]'),
    ).toBeTruthy();
  },
);

test.skipIf(isAndroid).each(["save", "copy"] as const)(
  "a %s error stays visible when the other action succeeds",
  async (failed) => {
    const clipboard = fixtureClipboard();
    const account = mount(true, true, { pending: pendingCopyPost });
    const copy = async () =>
      fireEvent.click(await screen.findByRole("button", { name: "Copy text" }));
    const save = async () => {
      fireEvent.click(await rowActions(root.message));
      fireEvent.click(
        (await savingMenu()).getByRole("button", { name: "Save" }),
      );
    };
    const refusal =
      failed === "save"
        ? "Couldn’t save the message. The server refused the request."
        : "Couldn’t copy the text.";
    if (failed === "save") {
      account.writeSavedPost.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
      await save();
    } else {
      clipboard.mockRejectedValueOnce(new Error("clipboard"));
      await copy();
    }
    const error = await screen.findByText(refusal);
    if (failed === "save") await copy();
    else await save();
    const success = await screen.findByText(
      failed === "save"
        ? "Text copied."
        : "Saved. Only you can see your saved messages.",
    );
    expect(success.closest(".workspace-announcement")).toBeTruthy();
    expect(
      error.closest('.workspace-feedback[data-shown="true"]'),
    ).toBeTruthy();
  },
);

test.runIf(isAndroid).each([
  [
    "Copy link",
    "Message link copied.",
    `https://chat.example.test/team/chat/winter/pl/${root.id}`,
  ],
  ["Copy text", "Text copied.", pendingCopyPost.message],
])(
  "a batched revoke and grant invalidates the pending %s",
  async (action, success, value) => {
    let report!: (allowed: boolean) => void;
    vi.mocked(clipboardPolicy.observeClipboardAllowed).mockImplementation(
      (changed) => {
        report = changed;
        changed(true);
        return () => {};
      },
    );
    const write = fixtureClipboard();
    const allow = holdClipboardRead();
    mount(true, true, { pending: pendingCopyPost });
    const origin =
      action === "Copy link"
        ? await rowActions(root.message)
        : await screen.findByRole("button", { name: action });
    if (action === "Copy link") fireEvent.click(origin);
    fireEvent.click(screen.getByRole("button", { name: action }));
    expect(clipboardPolicy.readClipboardAllowed).toHaveBeenCalledTimes(1);
    act(() => {
      report(false);
      report(true);
    });
    expect(origin.isConnected).toBe(true);
    await act(async () => allow(true));
    expect(write).not.toHaveBeenCalled();
    expect(screen.queryByText(success)).toBeNull();
    const allowNext = holdClipboardRead();
    fireEvent.click(screen.getByRole("button", { name: action }));
    act(() => report(true));
    await act(async () => allowNext(true));
    await screen.findByText(success);
    expect(write).toHaveBeenCalledExactlyOnceWith(value);
  },
);

test.runIf(isAndroid)(
  "closing and reopening a message menu abandons its pending clipboard check",
  async () => {
    const write = fixtureClipboard();
    const allow = holdClipboardRead();
    mount(true);
    const origin = await rowActions(root.message);
    fireEvent.click(origin);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(clipboardPolicy.readClipboardAllowed).toHaveBeenCalledTimes(1);
    handleEscape();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(origin));
    fireEvent.click(origin);
    const action = screen.getByRole("button", { name: "Copy link" });
    await act(async () => allow(true));
    expect(write).not.toHaveBeenCalled();
    expect(
      screen.queryByText(/Message link copied|Couldn’t copy the link/),
    ).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Reply in thread" }),
    );
    fireEvent.click(action);
    await screen.findByText("Message link copied.");
    expect(write).toHaveBeenCalledExactlyOnceWith(
      `https://chat.example.test/team/chat/winter/pl/${root.id}`,
    );
  },
);

test("closing a message menu after its write starts leaves the write and focus alone", async () => {
  const write = fixtureClipboard();
  let finish!: () => void;
  write.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  mount(true);
  const origin = await rowActions(root.message);
  fireEvent.click(origin);
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await waitFor(() =>
    expect(write).toHaveBeenCalledExactlyOnceWith(
      `https://chat.example.test/team/chat/winter/pl/${root.id}`,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const draft = screen.getByRole("textbox", { name: "Message #General…" });
  draft.focus();
  await act(async () => finish());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Message link copied.")).toBeNull();
  expect(document.activeElement).toBe(draft);
  expect(write).toHaveBeenCalledTimes(1);
});

test.each([
  { archived: true, writable: false },
  { direct: "D" },
  { direct: "G" },
] as const)(
  "copies a saved row offline within the open team: %o",
  async (options) => {
    const write = fixtureClipboard();
    mount(true, false, options);
    fireEvent.click(await rowActions(root.message));
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await screen.findByText("Message link copied.");
    expect(write).toHaveBeenCalledWith(
      `https://chat.example.test/team/chat/winter/pl/${root.id}`,
    );
  },
);

test.each([
  ["system_join_channel", userId, false],
  ["burn_on_read", "z".repeat(26), false],
  ["burn_on_read", userId, true],
])(
  "filters the published menu for %s and its author",
  async (type, rootAuthor, visible) => {
    mount(true, true, { type: String(type), rootAuthor: String(rootAuthor) });
    const row = (await screen.findByText(root.message)).closest("article");
    if (!row) throw Error("Missing message");
    const body = within(row).getByText(root.message);
    fireEvent.click(body, { detail: 1 });
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
    const trigger = within(row).queryByRole("button", {
      name: "Message actions",
    });
    expect(Boolean(trigger)).toBe(visible);
    if (trigger) {
      fireEvent.click(trigger);
      const menu = within(
        screen.getByRole("dialog", { name: "Message actions" }),
      );
      expect(menu.getByRole("button", { name: "Copy link" })).toBeTruthy();
      expect(menu.queryByRole("button", { name: /thread/i })).toBeNull();
    }
  },
);

test("a device policy change hides both copy actions while the channel thread action stays usable", async () => {
  let change!: (allowed: boolean) => void;
  const policy = vi
    .spyOn(clipboardPolicy, "observeClipboardAllowed")
    .mockImplementation((report) => {
      change = report;
      report(true);
      return () => {};
    });
  const write = fixtureClipboard();
  try {
    mount(true, true, { pending: pendingCopyPost });
    await screen.findByRole("button", { name: "Copy text" });
    const pending = screen
      .getByText("Previous local attempt")
      .closest("article");
    if (!pending) throw Error("No pending row");
    expect(
      within(pending).queryByRole("button", { name: "Message actions" }),
    ).toBeNull();
    fireEvent.click(await rowActions(root.message));
    const menu = screen.getByRole("dialog", { name: "Message actions" });
    const actions = within(menu);
    actions.getByRole("button", { name: "Copy link" }).focus();
    act(() => change(false));
    expect(menu.isConnected).toBe(true);
    expect(actions.queryByRole("button", { name: "Copy link" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
    expect(write).not.toHaveBeenCalled();
    const open = actions.getByRole("button", { name: "Reply in thread" });
    expect(document.activeElement).toBe(open);
    fireEvent.click(open);
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    expect(await within(pane).findByText(reply.message)).toBeTruthy();
    fireEvent.click(await rowActions(reply.message, pane));
    expect(
      (await savingMenu()).getByRole("button", { name: "Save" }),
    ).toBeTruthy();
    expect(clipboardPolicy.readClipboardAllowed).not.toHaveBeenCalled();
    act(() => change(true));
    expect(
      screen.getByRole("dialog", { name: "Message actions" }),
    ).toBeTruthy();
    act(() => change(false));
    expect(
      screen.getByRole("dialog", { name: "Message actions" }),
    ).toBeTruthy();
    handleEscape();
    handleEscape();
    act(() => change(true));
    expect(await rowActions(root.message)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
    await screen.findByText("Text copied.");
    expect(write.mock.calls).toEqual([["Previous local attempt"]]);
  } finally {
    policy.mockRestore();
  }
});

test("the Threads row and header menus copy the same root permalink", async () => {
  const write = fixtureClipboard();
  const account = mount(true);
  const source = unreadInbox(account);
  const url = `https://chat.example.test/team/chat/winter/pl/${source.id}`;
  fireEvent.click(await rowActions(root.message));
  const messageMenu = within(
    screen.getByRole("dialog", { name: "Message actions" }),
  );
  const linkPath = (menu: typeof messageMenu) =>
    menu
      .getByRole("button", { name: "Copy link" })
      .querySelector("svg path")
      ?.getAttribute("d");
  const messageLinkPath = linkPath(messageMenu);
  expect(messageLinkPath).toBeTruthy();
  fireEvent.click(messageMenu.getByRole("button", { name: "Close" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const entry = await screen.findByRole("button", {
    name: /Review this build/,
  });
  const row = entry.closest("li");
  if (!row) throw Error("Missing discussion row");
  const rowMenu = within(row).getByRole("button", {
    name: "Discussion actions",
  });
  const copyFrom = async (opener: HTMLElement, result: string) => {
    fireEvent.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Discussion actions" });
    const menu = within(dialog);
    expect(linkPath(menu)).toBe(messageLinkPath);
    fireEvent.click(menu.getByRole("button", { name: "Copy link" }));
    await screen.findByText(result);
    expect(dialog.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
  };
  await copyFrom(rowMenu, "Thread link copied.");
  expect(write).toHaveBeenCalledExactlyOnceWith(url);
  expect(account.readPostDestination).not.toHaveBeenCalled();
  expect(account.readThreadPage).not.toHaveBeenCalled();

  fireEvent.click(entry);
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText("Unread proof");
  const draft = pane.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(draft, { target: { value: "Keep the reply draft" } });
  const headerActions = pane.getByRole("button", {
    name: "Discussion actions",
  });
  write.mockRejectedValueOnce(Error("Clipboard denied"));
  await copyFrom(headerActions, "Couldn’t copy the link.");
  await copyFrom(headerActions, "Thread link copied.");
  expect(write.mock.calls).toEqual([[url], [url], [url]]);
  expect(draft.value).toBe("Keep the reply draft");
});

test("a thread opened from a flat channel copies the root link from its header", async () => {
  const write = fixtureClipboard();
  const account = mount(false);
  const row = (await screen.findByText(reply.message)).closest("article");
  if (!row) throw Error("Missing reply row");
  fireEvent.click(within(row).getByRole("button", { name: "Open thread" }));
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const opener = await pane.findByRole("button", {
    name: "Discussion actions",
  });
  const menuName = { name: "Discussion actions" };
  opener.focus();
  await userEvent.keyboard("{Enter>2/}");
  expect(write).not.toHaveBeenCalled();
  const dialog = within(screen.getByRole("dialog", menuName));
  const copy = dialog.getByRole("button", { name: "Copy link" });
  expect(dialog.queryByRole("button", { name: /Mark as/ })).toBeNull();
  expect(document.activeElement).toBe(copy);
  await userEvent.keyboard("{Enter>3/}");
  await screen.findByText("Thread link copied.");
  expect(write).toHaveBeenCalledExactlyOnceWith(
    `https://chat.example.test/team/chat/winter/pl/${root.id}`,
  );
  expect(account.readFollowedThreadState).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", menuName)).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("the thread header copies the root link while a read mark is pending or unavailable", async () => {
  const write = fixtureClipboard();
  const account = mount(true);
  const mark =
    deferred<Awaited<ReturnType<Connection["readFollowedThreadState"]>>>();
  account.readFollowedThreadState.mockReturnValue(mark.promise);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(root.message);
  const actions = await pane.findByRole("button", {
    name: "Discussion actions",
  });
  await waitFor(() =>
    expect(account.readFollowedThreadState).toHaveBeenCalledOnce(),
  );
  const copy = async () => {
    fireEvent.click(actions);
    const dialog = within(
      screen.getByRole("dialog", { name: "Discussion actions" }),
    );
    expect(dialog.queryByRole("button", { name: /Mark as/ })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Copy link" }));
    await screen.findByText("Thread link copied.");
    await waitFor(() => expect(document.activeElement).toBe(actions));
  };
  await copy();
  await act(async () => mark.reject(new TypeError("No response")));
  await copy();
  const url = `https://chat.example.test/team/chat/winter/pl/${root.id}`;
  expect(write.mock.calls).toEqual([[url], [url]]);
});

test.runIf(isAndroid)(
  "restoring clipboard permission leaves a copy-only discussion menu closed",
  async () => {
    let report!: (allowed: boolean) => void;
    vi.mocked(clipboardPolicy.observeClipboardAllowed).mockImplementation(
      (changed) => {
        report = changed;
        changed(true);
        return () => {};
      },
    );
    mount(true, false);
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const options = { name: "Discussion actions" };
    fireEvent.click(await pane.findByRole("button", options));
    const dialog = within(screen.getByRole("dialog", options));
    expect(dialog.getByRole("button", { name: "Copy link" })).toBeTruthy();
    expect(dialog.queryByRole("button", { name: /Mark as/ })).toBeNull();
    act(() => report(false));
    expect(pane.queryByRole("button", options)).toBeNull();
    expect(screen.queryByRole("dialog", options)).toBeNull();
    act(() => report(true));
    const restored = pane.getByRole("button", options);
    expect(restored.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog", options)).toBeNull();
    fireEvent.click(restored);
    expect(
      within(screen.getByRole("dialog", options)).getByRole("button", {
        name: "Copy link",
      }),
    ).toBeTruthy();
  },
);

test.runIf(isAndroid)(
  "the Threads row honors Android clipboard policy",
  async () => {
    const write = fixtureClipboard();
    const allow = holdClipboardRead();
    const account = mount(true);
    inboxRow(account);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    const opener = await screen.findByRole("button", {
      name: "Discussion actions",
    });
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await act(async () => allow(false));
    await screen.findByText("Couldn’t copy the link.");
    expect(write).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  },
);

test
  .runIf(isAndroid)
  .each(["reopening the menu", "restoring clipboard access"])(
  "%s lets the thread menu copy while an earlier policy read is pending",
  async (change) => {
    let report!: (allowed: boolean) => void;
    vi.mocked(clipboardPolicy.observeClipboardAllowed).mockImplementation(
      (changed) => {
        report = changed;
        changed(true);
        return () => {};
      },
    );
    const write = fixtureClipboard();
    const releaseFirst = holdClipboardRead();
    const releaseSecond = holdClipboardRead();
    const account = mount(true);
    inboxRow(account);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    const options = { name: "Discussion actions" };
    const opener = await screen.findByRole("button", options);
    const copy = { name: "Copy link" };
    fireEvent.click(opener);
    const first = within(screen.getByRole("dialog", options));
    fireEvent.click(first.getByRole("button", copy));
    if (change === "reopening the menu") {
      fireEvent.click(first.getByRole("button", { name: "Close" }));
      fireEvent.click(opener);
    } else {
      act(() => report(false));
      expect(first.queryByRole("button", copy)).toBeNull();
      act(() => report(true));
    }
    const second = within(screen.getByRole("dialog", options));
    const command = second.getByRole("button", copy);
    fireEvent.click(command);
    expect(clipboardPolicy.readClipboardAllowed).toHaveBeenCalledTimes(2);

    await act(async () => releaseFirst(true));
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(command);
    expect(clipboardPolicy.readClipboardAllowed).toHaveBeenCalledTimes(2);

    await act(async () => releaseSecond(true));
    await screen.findByText("Thread link copied.");
    expect(write).toHaveBeenCalledExactlyOnceWith(
      `https://chat.example.test/team/chat/winter/pl/${secondRoot.id}`,
    );
    expect(document.activeElement).toBe(opener);
  },
);
