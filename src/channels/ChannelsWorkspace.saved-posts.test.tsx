import {
  androidBack,
  deferred,
  handleEscape,
  mount,
  rowActions,
  savingMenu,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform.ts";
import * as clipboardPolicy from "../device/clipboard-policy.ts";
import * as historySync from "../mattermost/account-history-sync.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import * as accountRest from "../mattermost/native-rest.ts";
import * as navigationData from "../mattermost/navigation-data.ts";
import { bindAccountDirectoryReads } from "../mattermost/sidebar-read-queue.ts";
import { reply, root, team, userId } from "./workspace-thread.test-utils.ts";

test.each([
  ["mount", "history"],
  ["mount", "workspace"],
  ["refocus", "history"],
] as const)(
  "a team's sidebar takes priority across account handles on %s when %s starts first",
  async (entry, first) => {
    const server = "https://sidebar-order.example.test";
    const view = mount(false, false);
    bindAccountDirectoryReads(server, userId, view.lifetime);
    const held = deferred<void>();
    const started = deferred<void>();
    const visible = deferred<boolean>();
    const createSync = vi.spyOn(historySync, "accountHistorySync");
    mockIPC(async (op) => {
      switch (op) {
        case "open_rest_connection":
        case "begin_sidebar_load":
          return 17;
        case "read_joined_teams":
          return { teams: [team] };
        case "read_workspace_settings":
          return { preferences: {}, server: { collapsedThreads: "disabled" } };
        case "read_team_sidebar":
          return { data: { channels: [], categories: [] } };
        case "store_team_sidebar":
          return true;
      }
    });
    onTestFinished(clearMocks);
    const observer = await accountRest.openAccountRestConnection(
      server,
      userId,
    );
    vi.spyOn(observer, "refreshJoinedTeams").mockResolvedValue(true);
    const load = vi.spyOn(navigationData, "loadTeamDirectory");
    let backgroundSignal: AbortSignal | undefined;
    load.mockImplementation(async (_config, _user, teamId, signal) => {
      if (!backgroundSignal) {
        backgroundSignal = signal;
        started.resolve();
        await held.promise;
      }
      return { teamId, channels: [], categories: [] };
    });
    const catalog = () =>
      createSync.mock.calls[0][1].catalog(observer.lifetime);
    if (entry === "refocus") {
      view.refreshTeamSidebar.mockResolvedValueOnce(true);
      await act(async () => view.setOnline(true));
      await waitFor(() =>
        expect(view.refreshTeamSidebar).toHaveBeenCalledOnce(),
      );
      view.refreshTeamSidebar.mockClear();
    }
    view.refreshTeamSidebar.mockReturnValueOnce(visible.promise);
    let sweep: ReturnType<typeof catalog> | undefined;
    try {
      if (first === "history") {
        sweep = catalog();
        await started.promise;
      }
      if (entry === "mount") await act(async () => view.setOnline(true));
      else {
        const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
        fireEvent(window, new Event("blur"));
        focus.mockReturnValue(true);
        await act(async () => fireEvent(window, new Event("focus")));
      }
      await waitFor(() =>
        expect(view.refreshTeamSidebar).toHaveBeenCalledOnce(),
      );
      if (first === "history") {
        expect(backgroundSignal?.aborted).toBe(true);
      } else {
        sweep = catalog();
        await vi.waitFor(() =>
          expect(observer.refreshJoinedTeams).toHaveBeenCalled(),
        );
      }
      held.resolve();
      await act(async () => {});
      expect(load).toHaveBeenCalledTimes(first === "history" ? 1 : 0);
      await act(async () => visible.resolve(true));
      await sweep;
      expect(observer.refreshJoinedTeams).toHaveBeenCalledWith(
        observer.lifetime,
        "background",
      );
      expect(load).toHaveBeenCalledTimes(first === "history" ? 2 : 1);
    } finally {
      visible.resolve(true);
      held.resolve();
      await observer.close();
      await sweep?.catch(() => {});
      view.retire();
    }
  },
);

const knownAttachment = {
  id: "f".repeat(26),
  name: "draft_*_v2.txt",
};
const observedAttachments = {
  fileIds: [knownAttachment.id, "m".repeat(26)],
  files: [knownAttachment],
};

test.each([
  [
    "named and ID-only attachments",
    "",
    observedAttachments,
    "draft_*_v2.txt, Attachment 2",
  ],
  [
    "redacted attachments",
    "",
    { ...observedAttachments, redactedFileCount: 2 },
    null,
  ],
  ["an empty post", "", undefined, null],
  ["text before attachments", "**Comment**", observedAttachments, "Comment"],
] satisfies [string, string, LocalPost["attachments"], string | null][])(
  "uses the touch sheet excerpt for %s in the channel and the thread",
  async (_, message, attachments, expected) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("pointer: coarse"),
    }));
    const account = mount(true, true, { contents: { message, attachments } });
    const triggerName = /^Message actions ·/;
    async function checkExcerpt(trigger: HTMLElement) {
      fireEvent.click(trigger);
      const sheet = await screen.findByRole("dialog", {
        name: "Message actions",
      });
      const excerpt = sheet.querySelector(".post-actions-excerpt");
      expect(excerpt?.textContent ?? null).toBe(expected);
      fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(document.activeElement).toBe(trigger));
    }
    await checkExcerpt(
      await screen.findByRole("button", { name: triggerName }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    const trigger = await waitFor(() => {
      const row = thread.querySelector<HTMLElement>(
        `article[data-post-id="${reply.id}"]`,
      );
      if (!row) throw Error("Missing thread reply");
      return within(row).getByRole("button", { name: triggerName });
    });
    await checkExcerpt(trigger);
    expect(account.readPostFiles).not.toHaveBeenCalled();
  },
);

function holdSave(account: ReturnType<typeof mount>) {
  let finish!: () => void;
  account.writeSavedPost.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  return finish;
}

test.skipIf(isMobile)(
  "the same row button follows saved state and connectivity",
  async () => {
    const account = mount(true);
    const row = (await screen.findByText(root.message)).closest("article");
    if (!row) throw Error("Missing message");
    const button = within(row).getByRole("button", { name: "Save" });
    account.setOnline(false);
    fireEvent.click(button);
    await screen.findByText("Couldn’t save the message. You’re offline.");
    expect(account.writeSavedPost).not.toHaveBeenCalled();

    account.setOnline(true);
    fireEvent.click(button);
    expect(
      await within(row).findByRole("button", { name: "Remove from Saved" }),
    ).toBe(button);
    fireEvent.click(button);
    expect(await within(row).findByRole("button", { name: "Save" })).toBe(
      button,
    );
    expect(account.writeSavedPost.mock.calls).toEqual([
      [root.id, true],
      [root.id, false],
    ]);
  },
);

test("the saved item keeps keyboard focus while the first account answer arrives", async () => {
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (!this.classList.contains("post-actions-save"))
        return measure.call(this);
      const detail = this.querySelector("small")?.textContent;
      const height = detail?.includes("refused") ? 70 : detail ? 58 : 35;
      return new DOMRect(100, 100, 260, height);
    },
  );
  const account = mount(true, true, { savedReading: true });
  const opener = await rowActions(root.message);
  fireEvent.click(opener);
  const menu = await savingMenu();
  const button = menu.getByRole("button", { name: "Save" });
  button.focus();
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.style.minBlockSize).toBe("58px");
  expect(menu.getByText("Loading saved messages…")).toBeTruthy();
  expect(fireEvent.keyDown(button, { key: "Enter" })).toBe(false);
  act(() => {
    account.saved.finishRead(
      account.saved.beginRead(),
      new ResponseError(new Response(null, { status: 403 })),
    );
  });
  expect(
    menu.getByText("The server refused to load saved messages."),
  ).toBeTruthy();
  act(() => {
    account.saved.publish(account.saved.beginRead(), {
      ids: new Set([root.id]),
      upperBound: 1,
    });
  });
  expect(menu.getByRole("button", { name: "Remove from Saved" })).toBe(button);
  expect(button.style.minBlockSize).toBe("70px");
  expect(button.hasAttribute("aria-describedby")).toBe(false);
  expect(button.hasAttribute("aria-disabled")).toBe(false);
  expect(document.activeElement).toBe(button);
  expect(menu.getByRole("status").textContent).toBe("Remove from Saved");
  expect(fireEvent.keyDown(button, { key: "Enter", repeat: true })).toBe(false);
  expect(account.writeSavedPost).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(opener));
  fireEvent.click(opener);
  const reopened = (await savingMenu()).getByRole("button", {
    name: "Remove from Saved",
  });
  expect(reopened).not.toBe(button);
  expect(reopened.style.minBlockSize).toBe("");
});

test("holding Enter on Save leaves the restored menu opener idle until release", async () => {
  const account = mount(true);
  const settle = holdSave(account);
  const opener = await rowActions(root.message);
  fireEvent.click(opener);
  (await savingMenu()).getByRole("button", { name: "Save" }).focus();

  const keyboardState = await userEvent.keyboard("{Enter>3}");
  expect(document.activeElement).toBe(opener);
  expect(screen.queryByRole("dialog", { name: "Message actions" })).toBeNull();
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  expect(account.writeSavedPost).toHaveBeenCalledExactlyOnceWith(root.id, true);

  await userEvent.keyboard("{/Enter}{Enter>2/}", { keyboardState });
  const menu = await savingMenu();
  expect(menu.getByRole("button", { name: "Saving…" })).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  await act(async () => settle());
  menu.getByRole("button", { name: "Remove from Saved" }).focus();
  await userEvent.keyboard("[Space]", { keyboardState });
  await screen.findByText("Removed from Saved.");
  expect(account.writeSavedPost).toHaveBeenCalledTimes(2);
  expect(account.writeSavedPost).toHaveBeenLastCalledWith(root.id, false);
});

test("saves a published reply with clipboard denied in a read-only thread, with one confirmed write", async () => {
  vi.mocked(clipboardPolicy.observeClipboardAllowed).mockImplementation(
    (report) => {
      report(false);
      return () => {};
    },
  );
  const account = mount(true, true, { writable: false });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const opener = await rowActions(reply.message, thread);
  const wrote = holdSave(account);
  fireEvent.click(opener);
  let menu = await savingMenu();
  expect(menu.queryByRole("button", { name: "Copy link" })).toBeNull();
  fireEvent.click(menu.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
  fireEvent.click(opener);
  menu = await savingMenu();
  const pending = menu.getByRole("button", { name: "Saving…" });
  expect(pending.getAttribute("aria-disabled")).toBe("true");
  expect(pending.getAttribute("aria-busy")).toBe("true");
  fireEvent.click(pending);
  await act(async () => wrote());
  expect(account.writeSavedPost).toHaveBeenCalledExactlyOnceWith(
    reply.id,
    true,
  );
  expect(account.getSavedPostState(root.id)).toBe(false);
  expect(menu.getByRole("button", { name: "Remove from Saved" })).toBe(pending);
  await screen.findByText("Saved. Only you can see your saved messages.");
});

test("a refusal keeps the saved state, an uncertain write waits for a read, and known offline does not send", async () => {
  const account = mount(true);
  const opener = await rowActions(root.message);
  account.writeSavedPost.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.click(opener);
  fireEvent.click((await savingMenu()).getByRole("button", { name: "Save" }));
  await screen.findByText(
    "Couldn’t save the message. The server refused the request.",
  );
  expect(account.getSavedPostState(root.id)).toBe(false);
  account.writeSavedPost.mockImplementationOnce(async () => {
    account.saved.record(root.id, undefined);
    throw Error("The response was lost.");
  });
  fireEvent.click(opener);
  fireEvent.click((await savingMenu()).getByRole("button", { name: "Save" }));
  await screen.findByText("Couldn’t confirm whether the message was saved.");
  fireEvent.click(opener);
  const menu = await savingMenu();
  expect(
    menu.getByText("Couldn’t confirm whether the message was saved."),
  ).toBeTruthy();
  expect(
    menu.getByRole("button", { name: "Save" }).getAttribute("aria-disabled"),
  ).toBe("true");
  account.setOnline(false);
  expect(
    menu.getByText("Couldn’t confirm whether the message was saved."),
  ).toBeTruthy();
  act(() =>
    account.saved.publish(account.saved.beginRead(), {
      ids: new Set([root.id]),
      upperBound: 1,
    }),
  );
  fireEvent.click(menu.getByRole("button", { name: "Remove from Saved" }));
  await screen.findByText("Couldn’t remove it from Saved. You’re offline.");
  expect(account.writeSavedPost).toHaveBeenCalledTimes(2);
  expect(account.getSavedPostState(root.id)).toBe(true);
});

test("a pending bookmark result belongs to its workspace after navigation and disappears with the old account", async () => {
  const original = mount(true);
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "Keep my draft" } });
  const first = holdSave(original);
  fireEvent.click(await rowActions(root.message));
  fireEvent.click((await savingMenu()).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(original.writeSavedPost).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("textbox", { name: "Message #Design…" });
  await act(async () => first());
  await screen.findByText("Saved. Only you can see your saved messages.");
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #General…",
      })
    ).value,
  ).toBe("Keep my draft");
  const second = holdSave(original);
  fireEvent.click(await rowActions(root.message));
  fireEvent.click(
    (await savingMenu()).getByRole("button", { name: "Remove from Saved" }),
  );
  await waitFor(() => expect(original.writeSavedPost).toHaveBeenCalledTimes(2));
  original.unmount();
  mount(true);
  await act(async () => second());
  expect(screen.queryByText("Removed from Saved.")).toBeNull();
});

test.each([
  [true, root.message, root.id],
  [false, reply.message, root.id],
])(
  "opens the selected channel row's root through its message menu",
  async (collapsed, message, rootId) => {
    const account = mount(collapsed);
    const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #General…",
    });
    fireEvent.change(draft, { target: { value: "Keep this draft" } });
    const opener = await rowActions(message);
    const back = () =>
      androidBack ? act(() => androidBack?.()) : handleEscape();
    fireEvent.click(opener);
    back();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(account.readThreadPage).not.toHaveBeenCalled();

    fireEvent.click(opener);
    const menu = screen.getByRole("dialog", { name: "Message actions" });
    const open = within(menu).getByRole("button", { name: "Reply in thread" });
    expect(document.activeElement).toBe(open);
    act(() => {
      open.click();
      open.click();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    const displayedReply = await within(pane).findByText(reply.message);
    expect(document.activeElement).toBe(
      collapsed
        ? within(pane).getByRole("heading")
        : displayedReply.closest("article"),
    );
    expect(
      account.readThreadPage.mock.calls.map(([query]) => query.rootId),
    ).toEqual(collapsed ? [rootId] : [rootId, rootId]);

    fireEvent.click(await rowActions(reply.message, pane));
    const actions = within(
      screen.getByRole("dialog", { name: "Message actions" }),
    );
    expect(actions.getByRole("button", { name: "Reply" })).toBe(
      document.activeElement,
    );
    expect(actions.queryByRole("button", { name: /thread/i })).toBeNull();
    back();
    expect(pane.isConnected).toBe(true);
    const restoreFocus = vi.spyOn(opener, "focus");
    back();
    expect(pane.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(restoreFocus).toHaveBeenLastCalledWith({ preventScroll: true });
    expect(draft.value).toBe("Keep this draft");
  },
);
