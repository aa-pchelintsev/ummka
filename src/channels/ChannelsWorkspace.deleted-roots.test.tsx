import {
  type Connection,
  deferred,
  inboxRow,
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
import { accountPostReceipts } from "../mattermost/channel-event-receipts.ts";
import type { ChannelPostChange } from "../mattermost/channel-post-event.ts";
import * as privateSystem from "./PrivateSystemMessages.tsx";
import { startPrivateCommand } from "./workspace-private-reply.test-utils.ts";
import {
  design,
  foreign,
  general,
  liveReply,
  liveRoot,
  reply,
  root,
  secondRoot,
  team,
} from "./workspace-thread.test-utils.ts";
import { liveWorkspace } from "./workspace-thread-actions.test-utils.tsx";

test.each(["thread", "channel", "parked", "background", "activity", "local"])(
  "access loss in the %s case retires the in-flight personal command even after reopening",
  async (scope) => {
    const thread = scope !== "channel";
    const rootId = thread ? root.id : null;
    const personal = privateSystem.privateMessages();
    const account = mount(true, true, {
      second: true,
      accountEvents: true,
      privateReplies: personal,
    });
    await screen.findByRole("textbox", { name: "Message #General…" });
    if (thread) {
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
      );
      await screen.findByRole("textbox", { name: "Reply in thread…" });
    }
    const pending =
      deferred<Awaited<ReturnType<Connection["executeCardAction"]>>>();
    const { commands, send } = await startPrivateCommand(
      account.accountConnection,
      personal,
      rootId,
      pending.promise,
    );
    if (scope === "background" || scope === "activity") {
      fireEvent.click(screen.getByRole("button", { name: "Design" }));
      await screen.findByRole("heading", { name: "Design" });
      await act(async () =>
        account.deliverAccountNotice(
          scope === "activity"
            ? {
                kind: "postActivity",
                channelIds: [],
                deletedReply: false,
                post: removedOpenRoot,
              }
            : { kind: "posts", changes: [removedOpenRoot] },
        ),
      );
      expect(
        personal.read({ channelId: general, rootId: root.id }),
      ).toHaveLength(0);
    } else if (scope === "parked" || scope === "local") {
      fireEvent.click(screen.getByRole("button", { name: "Close thread" }));
      act(() => {
        if (scope === "local")
          account.notifyChannelHistoryChanged(general, undefined, [
            { kind: "remove", id: root.id, channelId: general },
          ]);
        else
          account.notifySourceChanged(general, {
            kind: "deleted",
            postId: root.id,
            rootId: null,
          });
      });
      expect(screen.getByText("Other receipt")).toBeTruthy();
      expect(
        personal.read({ channelId: general, rootId: root.id }),
      ).toHaveLength(0);
    } else {
      if (thread) {
        account.readThreadPage.mockRejectedValueOnce(
          new ResponseError(new Response(null, { status: 404 })),
        );
        account.refreshChannelHistory
          .mockRejectedValueOnce(
            new ResponseError(new Response(null, { status: 404 })),
          )
          .mockResolvedValue({ kind: "applied" });
      } else
        account.refreshChannelHistory.mockRejectedValueOnce(
          new ResponseError(new Response(null, { status: 403 })),
        );
      await act(async () =>
        account.deliverAccountNotice({
          kind: "posts",
          changes: [
            {
              kind: "created",
              audience: { mentioned: false, following: false },
              notification: { image: false, otherFile: false },
              channelId: general,
              postId: "j".repeat(26),
              rootId,
            },
          ],
        }),
      );
      if (thread) {
        await screen.findByText("This thread is no longer available.");
        expect(screen.getByText("Other receipt")).toBeTruthy();
        expect(
          screen.getByRole("textbox", { name: "Message #General…" }),
        ).toBeTruthy();
      } else
        await screen.findByRole("heading", {
          name: "This content is no longer available to your account.",
        });
    }
    await act(async () =>
      pending.resolve({
        kind: "accepted",
        triggerId: "t".repeat(26),
        gotoLocation: "https://example.test/obsolete",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await screen.findByRole("heading", { name: "Design" });
    if (!thread) await screen.findByText("Other receipt");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    await screen.findByRole("textbox", { name: "Message #General…" });
    expect(screen.queryByRole("button", { name: "Ship" })).toBeNull();
    expect(screen.queryByText(/obsolete/)).toBeNull();
    await commands?.send(account.accountConnection, "ship");
    expect(send).toHaveBeenCalledOnce();
  },
);

test("changing the open root inside one channel cancels the previous focused event read", async () => {
  const live = liveWorkspace(true, true);
  await live.openThread();
  const first = live.target();
  const response = deferred<{ kind: "applied" }>();
  live.account.refreshChannelHistory.mockReturnValueOnce(response.promise);
  const receiving = first.apply(
    { kind: "posts", changes: [liveReply] },
    first.signal,
  );
  const done = expect(receiving).rejects.toMatchObject({ name: "AbortError" });
  await waitFor(() =>
    expect(live.account.refreshChannelHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "focused", postId: root.id }),
      first.signal,
    ),
  );
  const other = (await screen.findByText(secondRoot.message)).closest(
    "article",
  );
  if (!other) throw Error("Missing second root");
  fireEvent.click(within(other).getByRole("button", { name: "Open thread" }));
  await waitFor(() => expect(first.signal.aborted).toBe(true));
  expect(live.target()).not.toBe(first);
  await act(async () => response.resolve({ kind: "applied" }));
  await done;
  expect(
    within(screen.getByRole("complementary", { name: "Thread" })).queryByText(
      root.message,
    ),
  ).toBeNull();
});

const removedOpenRoot = {
  kind: "deleted" as const,
  channelId: general,
  postId: root.id,
  rootId: null,
};

test("a signed deletion locks the open draft while history reconciliation is still blocked", async () => {
  const { account, openThread, target } = liveWorkspace();
  const pane = within(await openThread());
  const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const text = "Keep the last line to copy";
  fireEvent.change(field, { target: { value: text } });
  const entered = deferred<void>(),
    release = deferred<void>();
  account.refreshChannelHistory.mockImplementation(async () => {
    entered.resolve();
    await release.promise;
    throw Error("offline");
  });
  const mounted = target();
  const snapshot = mounted
    .apply({ kind: "reconcile" }, mounted.signal)
    .catch(() => {});
  try {
    await entered.promise;
    act(() =>
      account.notifySourceChanged(general, {
        kind: "deleted",
        postId: root.id,
        rootId: null,
      }),
    );
    const locked = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
      description: "Message deleted",
    });
    expect(locked).toBe(field);
    expect(locked.readOnly).toBe(true);
    locked.select();
    expect(locked.value.slice(locked.selectionStart, locked.selectionEnd)).toBe(
      text,
    );
    expect(
      pane.getByRole<HTMLButtonElement>("button", { name: "Send message" })
        .disabled,
    ).toBe(true);
    fireEvent.keyDown(locked, { key: "Enter" });
    expect(account.submitDraft).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await act(async () => snapshot);
  }
});

test("the current unsaved reply stays selectable after the signed root deletion", async () => {
  const { account, openThread, deliver } = liveWorkspace();
  const thread = await openThread();
  const pane = within(thread);
  const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const original = account.saveDraft.getMockImplementation();
  if (!original) throw Error("Missing draft storage");
  const write = deferred<void>();
  account.saveDraft.mockImplementationOnce(async (request) => {
    await write.promise;
    return original(request);
  });
  const message = "  What is left 🐻\n  ".repeat(60);
  // jsdom supplies no layout. Simulate the space above a software keyboard.
  let height = 840;
  thread.style.paddingBottom = "0px";
  field.style.lineHeight = "20px";
  Object.defineProperty(thread, "clientHeight", { get: () => height });
  Object.defineProperty(field, "clientWidth", { value: 390 });
  vi.spyOn(CSS, "supports").mockReturnValue(false);
  const resize = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: () => void) {}
      observe(element: Element) {
        if (element === thread) resize.add(this.callback);
      }
      unobserve(element: Element) {
        if (element === thread) resize.delete(this.callback);
      }
      disconnect() {
        resize.delete(this.callback);
      }
    },
  );
  fireEvent.change(field, { target: { value: message } });
  fireEvent.blur(field);
  await waitFor(() =>
    expect(account.saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: general, rootId: root.id, message }),
    ),
  );
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: root.id, channelId: general }],
  });
  const close = pane.getByRole("button", { name: "Close thread" });
  close.focus();
  try {
    await deliver(removedOpenRoot);
    const locked = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
      description: "Message deleted",
    });
    expect(locked === field).toBe(true);
    expect(locked.readOnly).toBe(true);
    expect(locked.disabled).toBe(false);
    const limit = () =>
      locked.parentElement?.style.getPropertyValue("--draft-text-limit");
    expect(limit()).toBe("420px");
    height = 300;
    for (const fit of resize) fit();
    await waitFor(() => expect(limit()).toBe("160px"));
    expect(document.activeElement).toBe(close);
    locked.focus();
    locked.select();
    expect(locked.value.slice(locked.selectionStart, locked.selectionEnd)).toBe(
      message,
    );
    expect(pane.queryByText(root.message)).toBeNull();
    expect(pane.queryByText(reply.message)).toBeNull();
    const send = pane.getByRole<HTMLButtonElement>("button", {
      name: "Send message",
    });
    expect(send.disabled).toBe(true);
    fireEvent.keyDown(locked, { key: "Enter" });
    fireEvent.keyDown(locked, { key: "Enter", metaKey: true });
    fireEvent.keyDown(locked, { key: "Enter", ctrlKey: true });
    send.click();
    expect(account.submitDraft).not.toHaveBeenCalled();
    await act(async () => write.resolve());
    expect(locked.value).toBe(message);
    fireEvent.click(close);
    expect(locked.isConnected).toBe(false);
    expect(screen.queryByDisplayValue(message)).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    write.resolve();
  }
});

test.each([false, true])(
  "the active reply keeps its DOM and backward selection when the signed root is deleted (CRT %s)",
  async (collapsed) => {
    const { account, openThread, deliver } = liveWorkspace(collapsed);
    const pane = within(await openThread());
    const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    const message = " Keep this thread draft 🐻\nLast typed line  ";
    fireEvent.change(field, { target: { value: message } });
    field.focus();
    field.setSelectionRange(6, 11, "backward");
    const focusLost = vi.fn();
    field.addEventListener("focusout", focusLost);
    account.applyChannelPostEvents.mockResolvedValue({
      result: { kind: "applied" },
      changes: [{ kind: "remove", id: root.id, channelId: general }],
    });

    await deliver(removedOpenRoot);

    const locked = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
      description: "Message deleted",
    });
    expect(locked === field).toBe(true);
    expect(focusLost).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(locked);
    expect([
      locked.selectionStart,
      locked.selectionEnd,
      locked.selectionDirection,
    ]).toEqual([6, 11, "backward"]);
    expect(locked.value).toBe(message);
    expect(locked.readOnly).toBe(true);
  },
);

test.each([
  { status: 404, restricted: false, keepsDraft: true },
  { status: 403, restricted: false, keepsDraft: false },
  { status: 404, restricted: true, keepsDraft: false },
])(
  "a signed deletion after an exact $status with history cutoff $restricted retains the open draft only while authorized",
  async ({ status, restricted, keepsDraft }) => {
    const { account, openThread, deliver } = liveWorkspace(false);
    const pending =
      deferred<Awaited<ReturnType<Connection["readThreadPage"]>>>();
    account.readThreadPage.mockReturnValueOnce(pending.promise);
    const pane = within(await openThread());
    const draft = "  Keep this reply 🐻\n";
    const editor = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    editor.focus();
    fireEvent.change(editor, { target: { value: draft } });
    await act(async () => {
      pending.reject(new ResponseError(new Response(null, { status })));
    });
    await pane.findByText("This thread is no longer available.");
    expect(editor.isConnected).toBe(false);
    expect(pane.queryByText("Message deleted")).toBeNull();
    expect(pane.queryByText(root.message)).toBeNull();
    expect(pane.queryByDisplayValue(draft)).toBeNull();
    account.applyChannelPostEvents.mockImplementation(async (_, changes) => ({
      result: { kind: "applied" },
      changes: changes.map(({ channelId, postId }) => ({
        kind: "remove",
        id: postId,
        channelId,
      })),
    }));
    await deliver({ ...removedOpenRoot, postId: "m".repeat(26) });
    expect(pane.queryByDisplayValue(draft)).toBeNull();
    await deliver({ ...removedOpenRoot, channelId: design });
    expect(pane.queryByDisplayValue(draft)).toBeNull();
    if (restricted) {
      account.refreshChannelHistory.mockResolvedValue({
        kind: "applied",
        firstInaccessiblePostTime: root.createAt + 1,
      });
      await deliver(liveRoot);
    }
    await deliver(removedOpenRoot);
    if (keepsDraft) {
      const locked = await pane.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
        description: "Message deleted",
      });
      expect(locked === editor).toBe(false);
      expect(locked.readOnly).toBe(true);
      expect(locked.disabled).toBe(false);
      expect(document.activeElement).not.toBe(locked);
      expect(pane.queryByText(root.message)).toBeNull();
      expect(pane.queryByText(reply.message)).toBeNull();
      locked.focus();
      locked.select();
      expect(document.activeElement).toBe(locked);
      expect(
        locked.value.slice(locked.selectionStart, locked.selectionEnd),
      ).toBe(draft);
      const send = pane.getByRole<HTMLButtonElement>("button", {
        name: "Send message",
      });
      expect(send.disabled).toBe(true);
      for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }])
        fireEvent.keyDown(locked, { key: "Enter", ...modifiers });
      send.click();
    } else {
      expect(pane.queryByDisplayValue(draft)).toBeNull();
      expect(pane.queryByText("Message deleted")).toBeNull();
    }
    expect(account.submitDraft).not.toHaveBeenCalled();
  },
);

test("a signed removal of another channel or an individual reply keeps the active reply editor writable", async () => {
  const { account, openThread, deliver } = liveWorkspace();
  const pane = within(await openThread());
  const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const message = "This reply still belongs here";
  fireEvent.change(field, { target: { value: message } });
  await deliver({ ...removedOpenRoot, channelId: design });
  expect(account.applyChannelPostEvents).not.toHaveBeenCalled();
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: reply.id, channelId: general }],
  });
  await deliver({ ...removedOpenRoot, postId: reply.id, rootId: root.id });
  expect(field.isConnected).toBe(true);
  expect(field.readOnly).toBe(false);
  expect(field.value).toBe(message);
  expect(pane.queryByText("Message deleted")).toBeNull();
  expect(pane.queryByText(reply.message)).toBeNull();
});

test("closing a deleted flat thread hides the signed removal before SQLite finishes", async () => {
  const { account, openThread, target } = liveWorkspace(false);
  const pane = within(await openThread());
  const gate =
    deferred<Awaited<ReturnType<Connection["applyChannelPostEvents"]>>>();
  account.applyChannelPostEvents.mockReturnValue(gate.promise);
  const owner = target();
  let completion: Promise<unknown> | undefined;
  await act(async () => {
    completion = owner
      .apply({ kind: "posts", changes: [removedOpenRoot] }, owner.signal)
      .catch((error: unknown) => error);
  });
  try {
    await pane.findByText("Message deleted");
    fireEvent.click(pane.getByRole("button", { name: "Close thread" }));
    const channel = within(
      screen.getByRole("region", { name: "Channel messages" }),
    );
    expect(channel.queryByText(root.message)).toBeNull();
    expect(channel.queryByText(reply.message)).toBeNull();
  } finally {
    await act(async () => {
      gate.resolve({ result: { kind: "applied" }, changes: [] });
      await completion;
    });
  }
});

test("a different account opening the same IDs gets no deleted draft or late event from the old owner", async () => {
  const old = liveWorkspace();
  const oldPane = within(await old.openThread());
  const privateMessage = "Only the previous account wrote this";
  fireEvent.change(oldPane.getByRole("textbox", { name: "Reply in thread…" }), {
    target: { value: privateMessage },
  });
  old.account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: root.id, channelId: general }],
  });
  await old.deliver(removedOpenRoot);
  expect(oldPane.getByDisplayValue(privateMessage)).toBeTruthy();
  const owner = old.target();
  old.account.unmount();
  expect(owner.signal.aborted).toBe(true);
  const next = liveWorkspace(true, false, foreign);
  const pane = within(await next.openThread());
  const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  await expect(
    owner.apply({ kind: "posts", changes: [removedOpenRoot] }, owner.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(field.readOnly).toBe(false);
  expect(field.value).toBe("");
  expect(screen.queryByDisplayValue(privateMessage)).toBeNull();
  expect(pane.queryByText("Message deleted")).toBeNull();
  expect(next.account.applyChannelPostEvents).not.toHaveBeenCalled();
});

test.each(["history", "membership"])(
  "a signed channel denial for a new post closes the deleted thread draft without a second history read (%s)",
  async (source) => {
    const { account, openThread, deliver } = liveWorkspace();
    const pane = within(await openThread());
    const field = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    const message = "Copy this until access is revoked";
    fireEvent.change(field, { target: { value: message } });
    account.applyChannelPostEvents.mockResolvedValue({
      result: { kind: "applied" },
      changes: [{ kind: "remove", id: root.id, channelId: general }],
    });
    await deliver(removedOpenRoot);
    expect(field.readOnly).toBe(true);
    expect(field.value).toBe(message);
    account.refreshChannelHistory
      .mockClear()
      .mockResolvedValue({ kind: "applied" });

    const event: ChannelPostChange = {
      kind: "created",
      channelId: general,
      postId: "k".repeat(26),
      rootId: null,
      audience: { mentioned: null, following: null },
      notification: {},
    };
    const receipts = accountPostReceipts();
    const [receipt] = receipts.track([event]);
    if (source === "membership") {
      receipts.retain(new Map());
    } else {
      receipt.revision = "1";
      receipts.commit([{ ...event, revision: "1" }], {
        result: { kind: "applied" },
        changes: [],
        refused: [event.postId],
        channelDenied: true,
      });
    }
    await deliver(event);
    expect(account.refreshChannelHistory).not.toHaveBeenCalled();
    expect(field.isConnected).toBe(false);
    expect(screen.queryByDisplayValue(message)).toBeNull();
  },
);

test.each([
  ["channel", "403", "open"],
  ["channel", "cutoff", "open"],
  ["inbox", "403", "open"],
  ["inbox", "cutoff", "open"],
  ["inbox", "403", "reopen"],
  ["inbox", "cutoff", "reopen"],
] as const)(
  "an open deleted draft in %s disappears on the %s proof while %s",
  async (surface, access, visit) => {
    const live = liveWorkspace();
    const { account, deliver, target } = live;
    const source = surface === "inbox" ? inboxRow(account) : root;
    if (surface === "inbox") {
      account.readThreadPage.mockResolvedValue({
        kind: "page",
        root: { ...source, rootId: "", messageSource: undefined },
        replies: [],
        next: null,
      });
      await screen.findByText(root.message);
      fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
    } else await live.openThread();
    const pane = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    const field = await pane.findByRole("textbox", {
      name: "Reply in thread…",
    });
    const message = "My unsaved answer, only in this authorized view";
    fireEvent.change(field, { target: { value: message } });
    account.applyChannelPostEvents.mockResolvedValue({
      result: { kind: "applied" },
      changes: [{ kind: "remove", id: source.id, channelId: source.channelId }],
    });
    await deliver({
      kind: "deleted",
      channelId: source.channelId,
      postId: source.id,
      rootId: null,
    });
    const locked = pane.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
      description: "Message deleted",
    });
    expect(locked.readOnly).toBe(true);
    expect(locked.value).toBe(message);
    if (surface === "inbox")
      expect(
        screen.queryByRole("button", { name: /Review this build/ }),
      ).toBeNull();
    account.readThreadPage.mockClear();
    account.refreshChannelHistory.mockClear();
    if (access === "403")
      account.refreshChannelHistory.mockRejectedValue(
        new ResponseError(new Response(null, { status: 403 })),
      );
    else
      account.refreshChannelHistory.mockResolvedValue({
        kind: "applied",
        firstInaccessiblePostTime: source.createAt + 1,
      });
    if (visit === "reopen") {
      fireEvent.click(pane.getByRole("button", { name: "Close thread" }));
      fireEvent.click(screen.getByRole("button", { name: "Message deleted" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Message deleted" }),
        ).toBeNull(),
      );
    } else {
      const owner = target();
      await act(async () => {
        try {
          await owner.apply({ kind: "reconcile" }, owner.signal);
        } catch (error) {
          expect(owner.signal.aborted).toBe(true);
          expect(error).toMatchObject({ name: "AbortError" });
        }
      });
    }
    expect(account.refreshChannelHistory).toHaveBeenCalledExactlyOnceWith(
      { kind: "latest", channelId: source.channelId, collapsedThreads: true },
      expect.any(AbortSignal),
    );
    if (surface === "inbox")
      expect(
        screen.queryByRole("button", { name: "Message deleted" }),
      ).toBeNull();
    expect(account.readThreadPage).not.toHaveBeenCalled();
    expect(screen.queryByDisplayValue(message)).toBeNull();
    expect(locked.isConnected).toBe(false);
  },
);

test("a deleted Inbox row stays redacted across selection and reentry and reopens after an access proof", async () => {
  const { account, deliver } = liveWorkspace();
  const first = inboxRow(account);
  const listed = (
    await account.readFollowedThreads({ teamId: team.id, unread: false })
  ).items[0];
  const next = {
    ...first,
    id: "y".repeat(26),
    message: "A second open thread",
  };
  account.readFollowedThreads.mockResolvedValue({
    items: [listed, { ...listed, id: next.id, post: next }],
    nextBefore: null,
  });
  const destination = await account.readPostDestination(first.id);
  const byId = new Map([
    [first.id, first],
    [next.id, next],
  ]);
  account.readPostDestination.mockImplementation(async (id) => ({
    ...destination,
    postId: id,
  }));
  account.readPostAnchor.mockImplementation(async (id) => {
    const post = byId.get(id);
    if (!post) throw Error("Missing inbox fixture");
    return { postId: id, channelId: post.channelId, rootId: null, post };
  });
  account.readThreadPage.mockImplementation(async ({ rootId }) => {
    const post = byId.get(rootId);
    if (!post) throw Error("Missing inbox fixture root");
    return {
      kind: "page",
      root: { ...post, rootId: "", messageSource: undefined },
      replies: [],
      next: null,
    };
  });
  await screen.findByText(root.message);
  fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Review this build/ }),
  );
  const oldPane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const oldField = await oldPane.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const message = "The draft belongs to the removed Inbox root";
  fireEvent.change(oldField, { target: { value: message } });
  oldField.focus();
  oldField.setSelectionRange(4, 15, "backward");
  account.applyChannelPostEvents.mockResolvedValue({
    result: { kind: "applied" },
    changes: [{ kind: "remove", id: first.id, channelId: first.channelId }],
  });
  await deliver({
    kind: "deleted",
    channelId: first.channelId,
    postId: first.id,
    rootId: null,
  });
  const kept = oldPane.getByDisplayValue<HTMLTextAreaElement>(message);
  expect(document.activeElement).toBe(kept);
  expect([kept.selectionStart, kept.selectionEnd]).toEqual([4, 15]);
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  const reads = account.readFollowedThreads.mock.calls.length;
  fireEvent.click(screen.getByRole("tab", { name: /Unread/ }));
  await waitFor(() =>
    expect(account.readFollowedThreads.mock.calls.length).toBeGreaterThan(
      reads,
    ),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /A second open thread/ }),
  );
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  expect(await pane.findByText(next.message)).toBeTruthy();
  expect(screen.queryByDisplayValue(message)).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  const access =
    deferred<Awaited<ReturnType<Connection["refreshChannelHistory"]>>>();
  account.refreshChannelHistory.mockReturnValueOnce(access.promise);
  const placeholder = screen.getByRole("button", { name: "Message deleted" });
  fireEvent.click(placeholder);
  const opening = await pane.findByText("Opening discussion…");
  expect(opening.getAttribute("role")).toBe("status");
  expect(
    opening.closest(".channels-pane-body > .reading-pane-loading"),
  ).toBeTruthy();
  await waitFor(() =>
    expect(account.refreshChannelHistory.mock.lastCall?.[0]).toMatchObject({
      channelId: first.channelId,
      kind: "latest",
    }),
  );
  expect(screen.queryByDisplayValue(message)).toBeNull();
  await act(async () => access.resolve({ kind: "applied" }));
  const reopened = await within(
    await screen.findByRole("complementary", { name: "Thread" }),
  ).findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
    description: "Message deleted",
  });
  expect(reopened.value).toBe(message);
  expect(reopened.readOnly).toBe(true);
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
  account.readFollowedThreads.mockResolvedValue({
    items: [{ ...listed, id: next.id, post: next }],
    nextBefore: null,
  });
  account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
  fireEvent.click(screen.getByRole("tab", { name: "Followed threads" }));
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await waitFor(() => expect(screen.queryByDisplayValue(message)).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
  expect(
    await screen.findByRole("button", { name: "Message deleted" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /Review this build/ }),
  ).toBeNull();
});

test.each(["earlier", "later"] as const)(
  "two deleted Inbox rows keep their places and own drafts when the %s row was removed first",
  async (firstRemoved) => {
    const { account, deliver } = liveWorkspace();
    const sample = inboxRow(account);
    const initial = await account.readFollowedThreads({
      teamId: team.id,
      unread: false,
    });
    const [listed] = initial.items;
    const posts = [
      { ...sample, message: "Inbox root A" },
      { ...sample, id: "y".repeat(26), message: "Inbox root B" },
      { ...sample, id: "n".repeat(26), message: "Inbox root C" },
    ];
    const page = posts.map((post) => ({ ...listed, id: post.id, post }));
    account.readFollowedThreads.mockResolvedValue({ ...initial, items: page });
    const destination = await account.readPostDestination(sample.id);
    account.readPostDestination.mockImplementation(async (id) => ({
      ...destination,
      postId: id,
    }));
    account.readPostAnchor.mockImplementation(async (id) => {
      const post = posts.find((candidate) => candidate.id === id);
      if (!post) throw Error("Missing Inbox fixture");
      return { postId: id, channelId: post.channelId, rootId: null, post };
    });
    account.readThreadPage.mockImplementation(async ({ rootId }) => {
      const post = posts.find((candidate) => candidate.id === rootId);
      if (!post) throw Error("Missing Inbox fixture");
      return {
        kind: "page",
        root: { ...post, rootId: "", messageSource: undefined },
        replies: [],
        next: null,
      };
    });
    const thread = () =>
      within(screen.getByRole("complementary", { name: "Thread" }));
    const label = "Reply in thread…";
    const openInbox = () =>
      fireEvent.click(screen.getByRole("button", { name: /^Threads/ }));
    const rowOrder = () =>
      Array.from(
        screen
          .getByRole("tabpanel")
          .querySelectorAll<HTMLElement>("[data-inbox-id]"),
      ).map((row) => row.dataset.inboxId);
    const expected = posts.map(({ id }) => id);
    const messages = ["  Reply to A 🐻\n", "Reply to B"];
    const order = firstRemoved === "earlier" ? [0, 1] : [1, 0];
    await screen.findByText(root.message);
    openInbox();
    await screen.findByRole("button", { name: /Inbox root C/ });
    expect(rowOrder()).toEqual(expected);
    for (const index of order) {
      const post = posts[index];
      fireEvent.click(
        screen.getByRole("button", { name: new RegExp(post.message) }),
      );
      await thread().findByText(post.message);
      fireEvent.change(await thread().findByRole("textbox", { name: label }), {
        target: { value: messages[index] },
      });
      account.applyChannelPostEvents.mockResolvedValue({
        result: { kind: "applied" },
        changes: [{ kind: "remove", id: post.id, channelId: post.channelId }],
      });
      await deliver({
        kind: "deleted",
        postId: post.id,
        channelId: post.channelId,
        rootId: null,
      });
      const field = await thread().findByRole<HTMLTextAreaElement>("textbox", {
        name: label,
        description: "Message deleted",
      });
      expect(field.readOnly).toBe(true);
      expect(field.value).toBe(messages[index]);
      expect(rowOrder()).toEqual(expected);
    }
    account.readFollowedThreads.mockResolvedValue({
      ...initial,
      items: [page[2]],
    });
    account.refreshChannelHistory.mockResolvedValue({ kind: "applied" });
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    await waitFor(() =>
      expect(screen.queryByRole("tablist", { name: "Threads" })).toBeNull(),
    );
    openInbox();
    await screen.findByRole("button", { name: /Inbox root C/ });
    expect(rowOrder()).toEqual(expected);
    const removed = screen.getAllByRole("button", { name: "Message deleted" });
    expect(removed).toHaveLength(2);
    for (const [index, placeholder] of removed.entries()) {
      fireEvent.click(placeholder);
      const field = await thread().findByRole<HTMLTextAreaElement>("textbox", {
        name: label,
        description: "Message deleted",
      });
      expect(field.value).toBe(messages[index]);
      expect(field.readOnly).toBe(true);
    }
    expect(account.submitDraft).not.toHaveBeenCalled();
  },
);
