import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { SavedComposerPreferences } from "../mattermost/saved-composer-preferences.ts";
import { design, fixture, reply, root } from "./navigation-app.test-utils.tsx";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: () => {} })),
}));
vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("../mattermost/installation-registry.ts", () => ({
  listInstallations: vi.fn(),
  readInstallationSelection: vi.fn(),
}));
vi.mock("../mattermost/native-rest.ts", () => ({
  getCurrentAccountId: vi.fn(),
  openAccountRestConnection: vi.fn(),
}));

const base: SavedComposerPreferences = {
  formattingBarHidden: { post: false, comment: true, edit: true },
};

function controls(field: HTMLTextAreaElement) {
  const editor = field.closest<HTMLElement>(".draft-box, .own-post-editor");
  if (!editor) throw Error("Missing editor");
  const ui = within(editor);
  return { ui, a: () => ui.getByRole("button", { name: "Formatting" }) };
}

function range(field: HTMLTextAreaElement) {
  return [field.selectionStart, field.selectionEnd, field.selectionDirection];
}

test("a late account snapshot leaves the editor and its backward selection intact", async () => {
  let release!: (value: SavedComposerPreferences) => void;
  const cache = new Promise<SavedComposerPreferences>((resolve) => {
    release = resolve;
  });
  const { account } = fixture({ readFormatting: () => cache });
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  const { a } = controls(field);
  expect(a().getAttribute("aria-disabled")).toBe("true");
  expect(a().getAttribute("aria-expanded")).toBe("false");
  const description = a().getAttribute("aria-describedby");
  expect(description && document.getElementById(description)?.textContent).toBe(
    "The formatting preference has not been loaded yet",
  );
  fireEvent.click(a());
  expect(account.updateFormattingBarPreference).not.toHaveBeenCalled();
  field.focus();
  fireEvent.change(field, { target: { value: "draft with selection" } });
  field.setSelectionRange(2, 9, "backward");
  await act(async () => release(base));
  expect(a().getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("textbox", { name: "Message #Home…" })).toBe(field);
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("draft with selection");
  expect(range(field)).toEqual([2, 9, "backward"]);
  expect(account.refreshComposerPreferences).not.toHaveBeenCalled();
});

test("a channel editor and its published root edit share post, while a right-pane reply and edit use their own keys", async () => {
  const { account } = fixture({ readFormatting: async () => base });
  const settings = await account.readWorkspaceSettings();
  settings.server = { ...settings.server, postEditLimitSeconds: "-1" };
  const roles = await account.readSavedTeamRoles();
  roles.definitions[0].permissions.push("edit_post");
  account.readChannelWindow.mockImplementation(async (query) => ({
    posts:
      query.channelId === design
        ? [
            {
              ...root,
              threadSummary: {
                replyCount: 1,
                participantIds: [root.userId],
                lastReplyAt: reply.createAt,
              },
            },
          ]
        : [],
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  const ordinary = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Design…",
  });
  const normal = controls(ordinary);
  const row = (await screen.findByText(root.message)).closest("article");
  if (!row) throw Error("Root article missing");
  fireEvent.click(within(row).getByRole("button", { name: /Message actions/ }));
  fireEvent.click(
    within(
      await screen.findByRole("dialog", { name: "Message actions" }),
    ).getByRole("button", { name: "Edit" }),
  );
  const editRoot = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  const editing = controls(editRoot);
  expect(normal.a().getAttribute("aria-expanded")).toBe("true");
  expect(editing.a().getAttribute("aria-expanded")).toBe("true");
  let finish!: (ack: "confirmed") => void;
  account.updateFormattingBarPreference.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  editRoot.setSelectionRange(3, 6, "backward");
  fireEvent.click(editing.a());
  expect(document.activeElement).toBe(editing.a());
  expect(normal.a().getAttribute("aria-busy")).toBe("true");
  expect(normal.a().getAttribute("aria-expanded")).toBe("false");
  expect(editing.a().getAttribute("aria-busy")).toBe("true");
  expect(editing.a().getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(normal.a());
  expect(editing.a().getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(editing.a());
  expect(normal.a().getAttribute("aria-expanded")).toBe("false");
  expect(account.updateFormattingBarPreference).toHaveBeenCalledExactlyOnceWith(
    "post",
    true,
    expect.any(AbortSignal),
  );
  fireEvent.click(editing.ui.getByRole("button", { name: "Preview" }));
  const preview = editing.ui.getByRole("region", { name: "Message preview" });
  await act(async () => finish("confirmed"));
  expect(document.activeElement).toBe(preview);
  expect(normal.a().getAttribute("aria-expanded")).toBe("false");
  fireEvent.keyDown(preview, { key: "Escape" });
  expect(editing.a().getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(editRoot);
  expect(range(editRoot)).toEqual([3, 6, "backward"]);

  fireEvent.click(editing.ui.getByRole("button", { name: "Cancel" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const replyField = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const replyEditor = controls(replyField);
  expect(replyEditor.a().getAttribute("aria-expanded")).toBe("false");
  account.updateFormattingBarPreference.mockResolvedValueOnce("confirmed");
  fireEvent.click(replyEditor.a());
  await waitFor(() =>
    expect(replyEditor.a().getAttribute("aria-expanded")).toBe("true"),
  );
  expect(account.updateFormattingBarPreference).toHaveBeenNthCalledWith(
    2,
    "comment",
    false,
    expect.any(AbortSignal),
  );
  const published = (await pane.findByText(reply.message)).closest("article");
  if (!published) throw Error("Reply article missing");
  fireEvent.click(
    within(published).getByRole("button", { name: /Message actions/ }),
  );
  fireEvent.click(
    within(
      await screen.findByRole("dialog", { name: "Message actions" }),
    ).getByRole("button", { name: "Edit" }),
  );
  const editReply = await pane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Edit message",
  });
  const inline = controls(editReply);
  expect(inline.a().getAttribute("aria-expanded")).toBe("false");
  account.updateFormattingBarPreference.mockRejectedValueOnce(
    new TypeError("no acknowledgment"),
  );
  fireEvent.click(inline.a());
  expect(inline.a().getAttribute("aria-expanded")).toBe("true");
  const check = await inline.ui.findByRole("button", { name: "Check" });
  expect(account.updateFormattingBarPreference).toHaveBeenNthCalledWith(
    3,
    "edit",
    false,
    expect.any(AbortSignal),
  );
  expect(inline.a().getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(inline.a());
  expect(account.updateFormattingBarPreference).toHaveBeenCalledTimes(3);
  account.refreshComposerPreferences.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 503 })),
  );
  fireEvent.click(check);
  await inline.ui.findByText("Couldn't check: no connection", {
    selector: "p",
  });
  expect(document.activeElement).toBe(check);
  account.refreshComposerPreferences.mockResolvedValueOnce({
    formattingBarHidden: { post: true, comment: false, edit: false },
  });
  fireEvent.click(check);
  await waitFor(() =>
    expect(inline.a().getAttribute("aria-expanded")).toBe("true"),
  );
  expect(document.activeElement).toBe(editReply);
  expect(account.updateFormattingBarPreference).toHaveBeenCalledTimes(3);
  expect(account.refreshComposerPreferences).toHaveBeenCalledTimes(2);
});

test("retiring the account withdraws a pending formatting control and ignores its delayed receipt", async () => {
  const { account, view, publishWorkspacePreferences } = fixture({
    readFormatting: async () => base,
  });
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  const old = controls(field);
  await waitFor(() =>
    expect(old.a().getAttribute("aria-expanded")).toBe("true"),
  );
  let signal: AbortSignal | undefined;
  let complete!: (ack: "confirmed") => void;
  account.updateFormattingBarPreference.mockImplementationOnce(
    (_key, _hidden, owned) => {
      signal = owned;
      return new Promise((resolve) => {
        complete = resolve;
      });
    },
  );
  fireEvent.click(old.a());
  expect(signal?.aborted).toBe(false);
  view.unmount();
  expect(signal?.aborted).toBe(true);
  expect(account.close).toHaveBeenCalledOnce();
  const localReads = account.readSavedComposerPreferences.mock.calls.length;
  publishWorkspacePreferences();
  await act(async () => complete("confirmed"));
  expect(account.readSavedComposerPreferences).toHaveBeenCalledTimes(
    localReads,
  );
  const { account: newOwner } = fixture({
    readFormatting: async () => ({
      formattingBarHidden: { post: false, comment: false, edit: true },
    }),
  });
  const next = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  expect(next).not.toBe(field);
  expect(controls(next).a().getAttribute("aria-expanded")).toBe("true");
  expect(newOwner.updateFormattingBarPreference).not.toHaveBeenCalled();
});

test.each([false, true])(
  "an explicit Check preserves a newer directory publication (newest resolves first: %s)",
  async (newestFirst) => {
    let holdReads = false;
    const reads: ((value: SavedComposerPreferences) => void)[] = [];
    const { account } = fixture({
      readFormatting: () =>
        holdReads
          ? new Promise((resolve) => {
              reads.push(resolve);
            })
          : Promise.resolve(base),
    });
    account.readChannelWindow.mockImplementation(async (query) => ({
      posts:
        query.channelId === design
          ? [
              {
                ...root,
                threadSummary: {
                  replyCount: 1,
                  participantIds: [root.userId],
                  lastReplyAt: reply.createAt,
                },
              },
            ]
          : [],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));
    fireEvent.click(await screen.findByRole("button", { name: "Design" }));
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Design…",
    });
    const normal = controls(field);
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const replyField = await pane.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    const replyEditor = controls(replyField);
    account.updateFormattingBarPreference.mockRejectedValueOnce(
      new TypeError("PUT response lost"),
    );
    fireEvent.click(normal.a());
    const check = await normal.ui.findByRole("button", { name: "Check" });
    let answer!: (value: SavedComposerPreferences) => void;
    account.refreshComposerPreferences.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    fireEvent.click(check);
    account.updateFormattingBarPreference.mockResolvedValueOnce("confirmed");
    fireEvent.click(replyEditor.a());
    await waitFor(() =>
      expect(replyEditor.a().getAttribute("aria-expanded")).toBe("true"),
    );
    holdReads = true;
    await act(async () => {
      await account.refreshJoinedTeams();
    });
    expect(reads).toHaveLength(1);
    const receipt = {
      formattingBarHidden: { post: true, comment: true, edit: true },
    };
    await act(async () => answer(receipt));
    expect(reads).toHaveLength(2);
    // The second account publication starts while the post-ACK cache read is held.
    await act(async () => {
      await account.refreshJoinedTeams();
    });
    expect(reads).toHaveLength(3);
    const older = {
      formattingBarHidden: { post: true, comment: false, edit: true },
    };
    const newer = {
      formattingBarHidden: { post: false, comment: false, edit: true },
    };
    if (newestFirst) {
      await act(async () => reads[2](newer));
      await act(async () => reads[1](older));
    } else {
      await act(async () => reads[1](older));
      expect(normal.a().getAttribute("aria-expanded")).toBe("false");
      await act(async () => reads[2](newer));
    }
    await act(async () => reads[0](older));
    expect(normal.a().getAttribute("aria-expanded")).toBe("true");
    expect(replyEditor.a().getAttribute("aria-expanded")).toBe("true");
    expect(account.refreshComposerPreferences).toHaveBeenCalledOnce();
    expect(
      account.updateFormattingBarPreference.mock.calls.map(([key, hidden]) => [
        key,
        hidden,
      ]),
    ).toEqual([
      ["post", true],
      ["comment", false],
    ]);
    expect(account.refreshJoinedTeams).toHaveBeenCalledTimes(3);
  },
);

test("a second click reverses the panel immediately and saves only after the first receipt", async () => {
  const { account } = fixture({ readFormatting: async () => base });
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
  const { a, ui } = controls(field);
  await waitFor(() => expect(a().getAttribute("aria-expanded")).toBe("true"));
  const writes = account.updateFormattingBarPreference;
  let done!: (value: "confirmed") => void;
  writes
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    )
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  fireEvent.click(a());
  expect(ui.queryByRole("group", { name: "Formatting" })).toBeNull();
  fireEvent.click(a());
  expect(ui.getByRole("group", { name: "Formatting" })).toBeTruthy();
  expect(writes).toHaveBeenCalledTimes(1);
  await act(async () => done("confirmed"));
  expect(writes.mock.calls.map(([key, hidden]) => [key, hidden])).toEqual([
    ["post", true],
    ["post", false],
  ]);
  expect(a().getAttribute("aria-expanded")).toBe("false");
  expect(a().hasAttribute("aria-busy")).toBe(false);
});

test.each([true, false])(
  "Check preserves a later click when a lost write was applied: %s",
  async (applied) => {
    const { account } = fixture({ readFormatting: async () => base });
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    const { a, ui } = controls(field);
    await waitFor(() => expect(a().getAttribute("aria-expanded")).toBe("true"));
    const writes = account.updateFormattingBarPreference;
    let loseResponse!: (error: Error) => void;
    writes
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            loseResponse = reject;
          }),
      )
      .mockResolvedValueOnce("confirmed");
    fireEvent.click(a());
    fireEvent.click(a());
    expect(a().getAttribute("aria-expanded")).toBe("true");
    await act(async () => loseResponse(new TypeError("response lost")));
    const check = await ui.findByRole("button", { name: "Check" });
    expect(writes).toHaveBeenCalledTimes(1);
    account.refreshComposerPreferences
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce({
        formattingBarHidden: { ...base.formattingBarHidden, post: applied },
      });
    fireEvent.click(check);
    await ui.findByText("Couldn't check: no connection", { selector: "p" });
    expect(writes).toHaveBeenCalledTimes(1);
    fireEvent.click(check);
    await waitFor(() => expect(check.isConnected).toBe(false));
    expect(writes.mock.calls.map(([, hidden]) => hidden)).toEqual(
      applied ? [true, false] : [true],
    );
    expect(a().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(field);
  },
);

test.each([
  { receipt: "lost", expected: [true, false], visible: true },
  { receipt: "confirmed", expected: [true, false], visible: true },
  { receipt: "reversed again", expected: [true], visible: false },
  { receipt: "updated elsewhere", expected: [true], visible: true },
  { receipt: "reversed after update", expected: [true, true], visible: false },
  { receipt: "pending update", expected: [true, true], visible: false },
  { receipt: "failed reconnect read", expected: [true, true], visible: false },
  { receipt: "both reads failed", expected: [true, true], visible: false },
])(
  "a pending choice can be reversed offline with the first receipt $receipt",
  async ({ receipt, expected, visible }) => {
    let saved = false;
    let releaseRead: (() => void) | undefined;
    const { account, publishWorkspacePreferences } = fixture({
      readFormatting: async () => ({
        formattingBarHidden: { ...base.formattingBarHidden, post: saved },
      }),
    });
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    const { a, ui } = controls(field);
    await waitFor(() => expect(a().getAttribute("aria-expanded")).toBe("true"));
    const writes = account.updateFormattingBarPreference;
    let finish!: () => void;
    writes
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = () => {
              if (receipt === "lost") return reject(new TypeError("lost"));
              saved = true;
              resolve("confirmed");
            };
          }),
      )
      .mockImplementationOnce(async (_key, hidden) => {
        saved = hidden;
        return "confirmed" as const;
      });
    fireEvent.click(a());
    const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      fireEvent(window, new Event("offline"));
      fireEvent.click(a());
      expect(a().getAttribute("aria-expanded")).toBe("true");
      await act(async () => finish());
      expect(a().getAttribute("aria-expanded")).toBe("true");
      if (
        receipt === "updated elsewhere" ||
        receipt === "reversed after update"
      ) {
        saved = false;
        await act(async () => publishWorkspacePreferences());
      }
      if (
        receipt === "pending update" ||
        receipt === "failed reconnect read" ||
        receipt === "both reads failed"
      ) {
        saved = false;
        account.readSavedComposerPreferences.mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              releaseRead = () =>
                receipt === "both reads failed"
                  ? reject(new Error("publication unavailable"))
                  : resolve(base);
            }),
        );
        await act(async () => publishWorkspacePreferences());
        expect(releaseRead).toBeDefined();
        if (receipt !== "pending update")
          account.readSavedComposerPreferences.mockRejectedValue(
            new Error("cache unavailable"),
          );
      }
      if (!visible) {
        fireEvent.click(a());
        expect(a().getAttribute("aria-expanded")).toBe("false");
      }
      expect(writes).toHaveBeenCalledTimes(1);
    } finally {
      network.mockRestore();
      await act(async () => {
        fireEvent(window, new Event("online"));
      });
    }
    await act(async () => releaseRead?.());
    if (receipt === "both reads failed") {
      expect(writes).toHaveBeenCalledTimes(1);
      account.refreshComposerPreferences.mockResolvedValueOnce(base);
      fireEvent.click(await ui.findByRole("button", { name: "Check" }));
    }
    if (receipt === "lost") {
      expect(writes).toHaveBeenCalledTimes(1);
      account.refreshComposerPreferences.mockResolvedValueOnce({
        formattingBarHidden: { ...base.formattingBarHidden, post: true },
      });
      fireEvent.click(await ui.findByRole("button", { name: "Check" }));
    }
    await waitFor(() => expect(a().hasAttribute("aria-busy")).toBe(false));
    expect(writes.mock.calls.map(([, hidden]) => hidden)).toEqual(expected);
    expect(a().getAttribute("aria-expanded")).toBe(String(visible));
  },
);

test.each([
  { status: 400, clicks: 1, changed: false, expected: [true] },
  { status: 400, clicks: 2, changed: true, expected: [true, false] },
  { status: 400, clicks: 3, changed: false, expected: [true, true] },
  { status: 400, clicks: 3, changed: true, expected: [true] },
  { status: 401, clicks: 3, changed: false, expected: [true] },
  { status: 403, clicks: 3, changed: false, expected: [true] },
  { status: 400, clicks: 2, changed: false, expected: [true] },
  { status: 403, clicks: 2, changed: true, expected: [true] },
])(
  "a $status refusal only rolls back the failed write after $clicks clicks (account changed: $changed)",
  async ({ status, clicks, changed, expected }) => {
    let saved = false;
    const { account, publishWorkspacePreferences } = fixture({
      readFormatting: async () => ({
        formattingBarHidden: { ...base.formattingBarHidden, post: saved },
      }),
    });
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    const { a } = controls(field);
    await waitFor(() => expect(a().getAttribute("aria-expanded")).toBe("true"));
    const writes = account.updateFormattingBarPreference;
    let refuse!: (error: Error) => void;
    writes
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            refuse = reject;
          }),
      )
      .mockImplementationOnce(async (_key, hidden) => {
        saved = hidden;
        return "confirmed" as const;
      });
    fireEvent.click(a());
    if (changed) {
      saved = true;
      await act(async () => publishWorkspacePreferences());
    }
    for (let i = 1; i < clicks; i++) fireEvent.click(a());
    expect(a().getAttribute("aria-expanded")).toBe(String(clicks % 2 === 0));
    await act(async () =>
      refuse(
        new ResponseError(
          Response.json(
            { id: "api.preference.refused", status_code: status },
            { status },
          ),
        ),
      ),
    );
    await waitFor(() => expect(a().hasAttribute("aria-busy")).toBe(false));
    expect(writes.mock.calls.map(([, hidden]) => hidden)).toEqual(expected);
    expect(a().getAttribute("aria-expanded")).toBe(String(!saved));
  },
);

test.each([true, false])(
  "a refused Formatting expansion restores only focus inside the closing panel: %s",
  async (inside) => {
    const { account } = fixture({
      readFormatting: async () => ({
        formattingBarHidden: { ...base.formattingBarHidden, post: true },
      }),
    });
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    const { a, ui } = controls(field);
    await waitFor(() => expect(a().getAttribute("aria-disabled")).toBeNull());
    let refuse!: (error: Error) => void;
    account.updateFormattingBarPreference.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    fireEvent.click(a());
    const bold = ui.getByRole("button", { name: "Bold" });
    bold.focus();
    expect(document.activeElement).toBe(bold);
    if (!inside) field.focus();
    await act(async () =>
      refuse(
        new ResponseError(
          Response.json(
            { id: "api.preference.refused", status_code: 400 },
            { status: 400 },
          ),
        ),
      ),
    );
    expect(bold.isConnected).toBe(false);
    expect(document.activeElement).toBe(inside ? a() : field);
  },
);

test.each(["shown", "hidden", "unavailable"])(
  "a queued hide waits for an overlapping publication when the receipt read fails (saved: %s)",
  async (saved) => {
    const { account, publishWorkspacePreferences } = fixture({
      readFormatting: async () => base,
    });
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Home…",
    });
    const { a, ui } = controls(field);
    await waitFor(() => expect(a().getAttribute("aria-expanded")).toBe("true"));
    const writes = account.updateFormattingBarPreference;
    let confirm!: () => void;
    writes
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            confirm = () => resolve("confirmed");
          }),
      )
      .mockResolvedValueOnce("confirmed");
    fireEvent.click(a());
    fireEvent.click(a());
    let release!: () => void;
    account.readSavedComposerPreferences
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            release = () =>
              saved === "unavailable"
                ? reject(new Error("publication unavailable"))
                : resolve({
                    formattingBarHidden: {
                      ...base.formattingBarHidden,
                      post: saved === "hidden",
                    },
                  });
          }),
      )
      .mockRejectedValue(new Error("cache unavailable"));
    await act(async () => publishWorkspacePreferences());
    fireEvent.click(a());
    await act(async () => confirm());
    expect(writes).toHaveBeenCalledOnce();
    expect(a().getAttribute("aria-busy")).toBe("true");
    await act(async () => release());
    if (saved === "unavailable") {
      expect(writes).toHaveBeenCalledOnce();
      account.refreshComposerPreferences.mockResolvedValueOnce(base);
      fireEvent.click(await ui.findByRole("button", { name: "Check" }));
    }
    await waitFor(() => expect(a().hasAttribute("aria-busy")).toBe(false));
    expect(writes.mock.calls.map(([, hidden]) => hidden)).toEqual(
      saved === "hidden" ? [true] : [true, true],
    );
    expect(a().getAttribute("aria-expanded")).toBe("false");
  },
);
