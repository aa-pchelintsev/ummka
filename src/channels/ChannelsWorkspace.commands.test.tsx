import {
  type Connection,
  deferred,
  mount,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import * as buildPlatform from "../build-platform";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { projectTeamSidebar } from "../mattermost/team-sidebar.ts";
import * as privateSystem from "./PrivateSystemMessages.tsx";
import * as channelHistoryReader from "./use-channel-timeline.ts";
import { checkClosedThreadReply } from "./workspace-private-reply.test-utils.ts";
import {
  design,
  foreign,
  general,
  reply,
  root,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";

test("losing the channel history position keeps the pending command actions available", async () => {
  const real = channelHistoryReader.useChannelTimeline;
  const spy = vi
    .spyOn(channelHistoryReader, "useChannelTimeline")
    .mockImplementation((...args) => ({
      ...real(...args),
      status: "positionLost",
    }));
  try {
    const account = mount(true, true, {
      privateReplies: privateSystem.privateMessages(),
    });
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #General…",
    });
    account.readDraft.mockResolvedValue({
      message: "/deploy",
      revision: "pending",
      commandPending: true,
    });
    fireEvent(window, new Event("focus"));
    await screen.findByRole("button", { name: "Clear field" });
    expect(field.readOnly).toBe(true);
    expect(
      screen.queryByRole("region", { name: "Channel messages" }),
    ).toBeNull();
  } finally {
    spy.mockRestore();
  }
});

test.each(["saved", "storageUnavailable"] as const)(
  "a dispatched command delivers its private reply after the thread closes (%s)",
  async (settlement) => {
    const personal = privateSystem.privateMessages();
    const account = mount(true, true, {
      privateReplies: personal,
      accountEvents: true,
    });
    const response =
      deferred<Awaited<ReturnType<Connection["submitDraftCommand"]>>>();
    await checkClosedThreadReply(account, personal, settlement, response);
  },
);

test("a refused thread leave keeps its explanation together with a failed readback", async () => {
  const personal = privateSystem.privateMessages();
  const account = mount(true, true, { privateReplies: personal });
  const save = account.saveDraft.getMockImplementation();
  expect.assert(save !== undefined);
  account.saveDraft.mockImplementation(async (change) => {
    const answer = await save(change);
    if (change.message === "")
      account.readDraft.mockRejectedValueOnce("history_storage_unavailable");
    return answer;
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const field = await thread.findByRole("textbox", {
    name: "Reply in thread…",
  });
  const pane = thread.getByRole("region", { name: "Replies" });
  Object.defineProperties(pane, {
    scrollHeight: { value: 700 },
    clientHeight: { value: 300 },
  });
  pane.scrollTop = 100;
  vi.spyOn(pane, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 390, 300),
  );
  fireEvent.scroll(pane);
  fireEvent.change(field, { target: { value: "/leave" } });
  fireEvent.click(thread.getByRole("button", { name: "Run command" }));
  await waitFor(() =>
    expect(personal.read({ channelId: general, rootId: root.id })).toHaveLength(
      2,
    ),
  );
  const tray = screen
    .getByRole("complementary", { name: "Thread" })
    .querySelector<HTMLElement>(".historical-private-message");
  expect.assert(tray != null);
  expect(tray.textContent).toContain("doesn’t work in a thread");
  expect(tray.textContent).toContain("Couldn’t read the saved draft");
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});
test("thread leave preserves its local refusal when the saved draft cannot be cleared", async () => {
  const personal = privateSystem.privateMessages();
  const account = mount(true, true, { privateReplies: personal });
  const save = account.saveDraft.getMockImplementation();
  if (!save) throw Error("missing fixture writer");
  account.saveDraft.mockImplementation((change) => {
    if (change.message === "")
      return Promise.reject("history_storage_unavailable");
    return save(change);
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const field = await thread.findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(field, { target: { value: "/leave " } });
  fireEvent.click(thread.getByRole("button", { name: "Run command" }));
  await waitFor(() =>
    expect(
      personal.read({ channelId: general, rootId: root.id }).map((n) => n.text),
    ).toEqual([
      "`/leave` doesn’t work in a thread. Leave from the channel instead.",
      "Couldn’t clear the draft.",
    ]),
  );
  expect((field as HTMLTextAreaElement).value).toBe("/leave ");
});

test("the thread /leave response is personal, dismissible, and returns focus to its editor", async () => {
  const personal = privateSystem.privateMessages();
  const account = mount(true, true, { privateReplies: personal });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const reply = await thread.findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(reply, { target: { value: "/leave " } });
  fireEvent.click(thread.getByRole("button", { name: "Run command" }));
  await thread.findByRole("button", {
    name: "Dismiss private response",
  });
  await waitFor(() => expect((reply as HTMLTextAreaElement).value).toBe(""));
  expect(personal.read({ channelId: general })).toHaveLength(0);
  expect(
    thread
      .getAllByRole("status")
      .some((status) =>
        status.textContent?.includes("doesn’t work in a thread"),
      ),
  ).toBe(true);
  fireEvent.click(thread.getByRole("button", { name: "Close thread" }));
  expect(reply.isConnected).toBe(false);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const reopened = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const field = await reopened.findByRole("textbox", {
    name: "Reply in thread…",
  });
  const dismiss = reopened.getByRole("button", {
    name: "Dismiss private response",
  });
  dismiss.focus();
  fireEvent.click(dismiss);
  expect(reopened.queryByText("Only visible to you")).toBeNull();
  expect(document.activeElement).toBe(field);
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});
test.each(["town-square", "guest", "group"] as const)(
  "the %s restriction consumes /leave in this channel without changing membership",
  async (leaveRule) => {
    const personal = privateSystem.privateMessages();
    const account = mount(true, true, { privateReplies: personal, leaveRule });
    const field = await screen.findByRole("textbox", {
      name: "Message #General…",
    });
    fireEvent.change(field, { target: { value: "/leave" } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    await screen.findByRole("button", { name: "Dismiss private response" });
    expect(personal.read({ channelId: general })[0]?.text).toContain(
      leaveRule === "town-square" ? "Town Square" : "permission",
    );
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);
test.each([
  "open",
  "confirm",
  "cancel",
  "stale",
  "read failed",
  "second read failed",
  "switch",
] as const)(
  "channel /leave handles %s through the normal editor",
  async (mode) => {
    const account = mount(true, true, {
      privateChannel: mode !== "open",
      privateReplies: privateSystem.privateMessages(),
    });
    account.changeOwnMembership.mockResolvedValue({
      kind: "refused",
      refusal: { message: "denied", status: 403, code: "denied" },
    });
    const field = await screen.findByRole("textbox", {
      name: "Message #General…",
    });
    fireEvent.change(field, { target: { value: "/leave" } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    if (mode !== "open") {
      const dialog = await screen.findByRole("dialog", {
        name: "Leave private channel?",
      });
      const buttons = within(dialog);
      expect(document.activeElement).toBe(
        buttons.getByRole("button", { name: "Cancel" }),
      );
      expect(account.changeOwnMembership).not.toHaveBeenCalled();
      if (mode === "switch") {
        account.unmount();
        expect(dialog.isConnected).toBe(false);
        return;
      }
      if (mode === "cancel") {
        fireEvent.click(buttons.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(dialog.isConnected).toBe(false));
        expect((field as HTMLTextAreaElement).value).toBe("/leave");
        return;
      }
      if (mode === "stale")
        account.readDraft.mockResolvedValue({
          message: "replacement",
          revision: "new",
        });
      if (mode === "read failed")
        account.readDraft.mockRejectedValueOnce("history_storage_unavailable");
      const membershipRequest = vi.fn();
      if (mode === "second read failed") {
        account.changeOwnMembership.mockImplementationOnce(
          async (_target, _change, _signal, check) => {
            account.readDraft.mockRejectedValueOnce(
              "history_storage_unavailable",
            );
            await check?.();
            membershipRequest();
            return { kind: "unauthorized" };
          },
        );
      }
      fireEvent.click(buttons.getByRole("button", { name: "Leave channel" }));
      if (mode === "read failed" || mode === "second read failed") {
        await screen.findByRole("article", { name: /Only visible to you/ });
        expect(
          screen.getAllByText("Couldn’t read the saved draft on this device.")
            .length,
        ).toBeGreaterThan(0);
        expect(membershipRequest).not.toHaveBeenCalled();
        expect(account.changeOwnMembership).toHaveBeenCalledTimes(
          mode === "read failed" ? 0 : 1,
        );
        expect((field as HTMLTextAreaElement).value).toBe("/leave");
        return;
      }
      if (mode === "stale") {
        await waitFor(() =>
          expect((field as HTMLTextAreaElement).value).toBe("replacement"),
        );
        expect(account.changeOwnMembership).not.toHaveBeenCalled();
        return;
      }
    }
    await waitFor(() =>
      expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
        { kind: "channel", id: general, teamId: team.id },
        "leave",
        expect.any(AbortSignal),
        expect.any(Function),
      ),
    );
  },
);

test.each(["D", "G"] as const)(
  "/leave hides a %s conversation using its preference and retains the reply draft",
  async (direct) => {
    const account = mount(true, true, {
      direct,
      directProfile: channelProfile({ id: "v".repeat(26), username: "vera" }),
    });
    const read = account.readTeamSidebar.getMockImplementation();
    expect.assert(read);
    account.readTeamSidebar.mockImplementation(async (...args) => ({
      ...(await read(...args)),
      selection: {
        kind: "channel",
        channelId: general,
        version: "2".repeat(32),
      },
    }));
    await account.saveDraft({
      channelId: general,
      rootId: root.id,
      expectedRevision: null,
      message: "keep reply",
    });
    const field = await screen.findByRole("textbox");
    fireEvent.change(field, { target: { value: "/leave " } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    await waitFor(() =>
      expect(account.closeKnownConversation).toHaveBeenCalledExactlyOnceWith(
        team.id,
        general,
        expect.any(AbortSignal),
        expect.any(Function),
      ),
    );
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        account.saveDraft.mock.calls.some(
          ([request]) =>
            request.channelId === general &&
            !request.rootId &&
            request.message === "",
        ),
      ).toBe(true),
    );
    expect(
      (await account.readDraft({ channelId: general, rootId: root.id }))
        .message,
    ).toBe("keep reply");
  },
);

test.each(["refused", "open after readback"] as const)(
  "/leave keeps the conversation draft when hiding is %s",
  async (outcome) => {
    const personal = privateSystem.privateMessages();
    const account = mount(true, true, {
      direct: "D",
      directProfile: channelProfile({ id: "v".repeat(26), username: "vera" }),
      privateReplies: personal,
    });
    const read = account.readTeamSidebar.getMockImplementation();
    expect.assert(read);
    account.readTeamSidebar.mockImplementation(async (...args) => ({
      ...(await read(...args)),
      selection: {
        kind: "channel",
        channelId: general,
        version: "2".repeat(32),
      },
    }));
    const error =
      outcome === "refused"
        ? new ResponseError(
            Response.json({ id: "denied", status_code: 403 }, { status: 403 }),
          )
        : new TypeError("response lost");
    account.closeKnownConversation.mockRejectedValueOnce(error);
    account.readKnownConversationVisibility.mockResolvedValue("open");

    const field = await screen.findByRole("textbox");
    fireEvent.change(field, { target: { value: "/leave" } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    await screen.findByRole("button", { name: "Dismiss private response" });
    expect(account.closeKnownConversation).toHaveBeenCalledTimes(1);
    expect(account.readKnownConversationVisibility).toHaveBeenCalledTimes(
      outcome === "refused" ? 0 : 1,
    );
    expect((await account.readDraft({ channelId: general })).message).toBe(
      "/leave",
    );
    expect((field as HTMLTextAreaElement).value).toBe("/leave");
  },
);

test.each([{ kind: "applied" }, { kind: "unconfirmed" }] as const)(
  "/leave checks $kind membership without submitting the command a second time",
  async (receipt) => {
    const account = mount(true);
    account.changeOwnMembership.mockResolvedValue(receipt);
    account.readOwnChannelMembership.mockResolvedValue("absent");
    const field = await screen.findByRole("textbox", {
      name: "Message #General…",
    });
    fireEvent.change(field, { target: { value: "/leave " } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    await waitFor(() =>
      expect(account.readOwnChannelMembership).toHaveBeenCalledWith(
        team.id,
        general,
        expect.any(AbortSignal),
      ),
    );
    expect(account.changeOwnMembership).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);
test("going offline while confirming /leave cancels the prompt and reconnecting does not retry", async () => {
  const account = mount(true, true, { privateChannel: true });
  const field = await screen.findByRole("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(field, { target: { value: "/leave" } });
  fireEvent.click(screen.getByRole("button", { name: "Run command" }));
  await screen.findByRole("dialog", { name: "Leave private channel?" });
  await act(async () => account.setOnline(false));
  expect(
    screen.queryByRole("dialog", { name: "Leave private channel?" }),
  ).toBeNull();
  await act(async () => account.setOnline(true));
  expect(screen.getByDisplayValue("/leave")).toBeTruthy();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test("an offline transition invalidates /leave while its final revision read is pending", async () => {
  const account = mount(true, true, { privateChannel: true });
  const field = await screen.findByRole("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(field, { target: { value: "/leave " } });
  fireEvent.click(screen.getByRole("button", { name: "Run command" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Leave private channel?",
  });
  const gate = deferred<void>(),
    entered = deferred<void>();
  const read = account.readDraft.getMockImplementation();
  expect.assert(read);
  account.readDraft.mockImplementationOnce(async (place) => {
    entered.resolve();
    await gate.promise;
    return read(place);
  });
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Leave channel" }),
  );
  await entered.promise;
  await act(async () => account.setOnline(false));
  await act(async () => account.setOnline(true));
  await act(async () => gate.resolve());
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #General…",
      })
    ).value,
  ).toBe("/leave ");
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test("a reconnect during sidebar preparation does not dispatch /leave in a direct conversation", async () => {
  const account = mount(true, true, {
    direct: "D",
    directProfile: channelProfile({ id: "v".repeat(26), username: "vera" }),
  });
  const field = await screen.findByRole("textbox");
  const gate = deferred<void>(),
    entered = deferred<void>();
  const read = account.readTeamSidebar.getMockImplementation();
  expect.assert(read);
  account.readTeamSidebar.mockImplementationOnce(async (...args) => {
    entered.resolve();
    await gate.promise;
    return {
      ...(await read(...args)),
      selection: {
        kind: "channel",
        channelId: general,
        version: "2".repeat(32),
      },
    };
  });
  fireEvent.change(field, { target: { value: "/leave" } });
  fireEvent.click(screen.getByRole("button", { name: "Run command" }));
  await entered.promise;
  await act(async () => account.setOnline(false));
  await act(async () => account.setOnline(true));
  await act(async () => gate.resolve());
  expect(account.closeKnownConversation).not.toHaveBeenCalled();
  expect((await screen.findByRole<HTMLTextAreaElement>("textbox")).value).toBe(
    "/leave",
  );
});
test.skipIf(!buildPlatform.targetPlatform).each([
  { kind: "D", selected: true },
  { kind: "G", selected: true },
  { kind: "D", selected: false },
  { kind: "G", selected: false },
] as const)(
  "/leave from Drafts closes a cross-team $kind in its signed catalog (saved selection matches: $selected)",
  async ({ kind, selected }) => {
    const catalogTeamId = "x".repeat(26);
    const channel = projectTeamSidebar({
      teamId: catalogTeamId,
      channels: [
        {
          channel: {
            id: design,
            name: kind === "D" ? [userId, foreign].sort().join("__") : "group",
            displayName: "Study group",
            type: kind,
            deleteAt: 0,
          },
          membership: { channelId: design, userId, roles: "writer" },
        },
      ],
      categories: [],
    }).channels[0];
    const address = { channelId: design };
    const row = {
      ...address,
      rootId: null,
      origin: "local" as const,
      message: "Private draft",
      editedAt: 200,
      fileCount: 0,
      serverAlternative: null,
    };
    const account = mount(true, true, {
      otherTeamDraft: true,
      workingDrafts: {
        readWorkingDrafts: async () => ({
          kind: "list",
          server: { kind: "available" },
          drafts: [row],
        }),
        readWorkingDraft: async () => ({
          kind: "address",
          server: { kind: "available" },
          files: [],
          personalChannel: { ...channel, catalogTeamId },
          draft: {
            origin: "local",
            local: { message: row.message, revision: "d1" },
            serverDraft: null,
            serverVersion: null,
            serverAdoption: null,
            serverComparison: "missing",
          },
        }),
        adoptWorkingServerDraft: vi.fn(),
      },
    });
    const read = account.readTeamSidebar.getMockImplementation();
    expect.assert(read);
    account.readTeamSidebar.mockImplementation(async (...args) => ({
      ...(await read(...args)),
      selection: {
        kind: "channel",
        channelId: selected ? design : general,
        version: "2".repeat(32),
      },
    }));
    account.closeKnownConversation.mockImplementation(
      async (_team, _id, _signal, check) => {
        expect.assert(check);
        await check();
        return "confirmed";
      },
    );
    await account.saveDraft({
      ...address,
      expectedRevision: null,
      message: row.message,
    });
    const drafts = await screen.findByRole("button", { name: /^Drafts/ });
    await waitFor(() => expect(drafts.textContent).toBe("Drafts1"));
    fireEvent.click(drafts);
    fireEvent.click(
      await screen.findByRole("button", { name: /Private draft/ }),
    );
    const field = await screen.findByDisplayValue(row.message);
    fireEvent.change(field, { target: { value: "/leave" } });
    fireEvent.click(screen.getByRole("button", { name: "Run command" }));
    await waitFor(() =>
      expect(account.closeKnownConversation).toHaveBeenCalledExactlyOnceWith(
        catalogTeamId,
        design,
        expect.any(AbortSignal),
        expect.any(Function),
      ),
    );
    await waitFor(() => expect(field.isConnected).toBe(false));
    if (selected) {
      expect(account.replaceSidebarSelection).toHaveBeenCalledExactlyOnceWith(
        team.id,
        "2".repeat(32),
        { kind: "list" },
      );
    } else expect(account.replaceSidebarSelection).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("button", { name: /Private draft/ }),
    ).toBeTruthy();
    expect((await account.readDraft(address)).message).toBe("");
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

test("Reply from a message menu quotes the whole post into the editor that owns the menu", async () => {
  const markdown = "A __bold__ line\n\n> nested";
  mount(true, true, {
    contents: { message: markdown },
    threadRootText: markdown,
  });
  const expected = "> A __bold__ line\n>\n> > nested\n\n";
  const command = vi.fn(() => true);
  const old = Object.getOwnPropertyDescriptor(document, "execCommand");
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: command,
  });
  const choose = async (container: Element, firstAction: string) => {
    const more = container.querySelector<HTMLButtonElement>(
      ".timeline-post-actions",
    );
    expect.assert(more);
    fireEvent.click(more);
    const dialog = within(await screen.findByRole("dialog"));
    expect(document.activeElement).toBe(
      dialog.getByRole("button", { name: firstAction }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Reply" }));
  };
  try {
    const channel = (await screen.findByRole("textbox", {
      name: "Message #General…",
    })) as HTMLTextAreaElement;
    fireEvent.change(channel, { target: { value: "draft" } });
    channel.setSelectionRange(1, 1);
    Object.defineProperty(channel, "scrollHeight", { value: 640 });
    const row = document.querySelector(
      '.channels-conversation [data-post-id="' + root.id + '"]',
    );
    expect.assert(row);
    await choose(row, "Reply in thread");
    expect(channel.scrollTop).toBe(640);
    expect(document.activeElement).toBe(channel);
    expect(channel.selectionStart).toBe(5);
    expect(command).toHaveBeenLastCalledWith(
      "insertText",
      false,
      "\n\n" + expected,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = (await screen.findByRole("textbox", {
      name: "Reply in thread…",
    })) as HTMLTextAreaElement;
    const pane = thread.closest(".thread-window");
    expect.assert(pane);
    await waitFor(() =>
      expect(
        pane.querySelector('[data-post-id="' + reply.id + '"]'),
      ).toBeTruthy(),
    );
    const threadRow = pane.querySelector('[data-post-id="' + reply.id + '"]');
    expect.assert(threadRow);
    await choose(threadRow, "Reply");
    expect(command).toHaveBeenLastCalledWith("insertText", false, expected);
    expect(document.activeElement).toBe(thread);
    expect(channel.value).toBe("draft");
  } finally {
    if (old) Object.defineProperty(document, "execCommand", old);
    else Reflect.deleteProperty(document, "execCommand");
  }
});

test.each([
  { name: "no message text", options: { contents: { message: " " } } },
  { name: "an archived channel", options: { archived: true } },
])("omits menu Reply for $name", async ({ options }) => {
  mount(true, true, options);
  const more = await waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>(
      '.channels-conversation [data-post-id="' +
        root.id +
        '"] .timeline-post-actions',
    );
    expect.assert(button);
    return button;
  });
  fireEvent.click(more);
  const menu = within(await screen.findByRole("dialog"));
  expect(menu.queryByRole("button", { name: "Reply" })).toBeNull();
});
