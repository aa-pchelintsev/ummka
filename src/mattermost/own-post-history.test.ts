import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { PostsApi, ResponseError } from "../../vendor/mattermost/index.js";
import { channelPostChange } from "./channel-post-records.ts";
import type { LocalPost } from "./local-history.ts";
import { openAccountRestConnection } from "./native-rest.ts";
import { ConfirmedPostHistoryError } from "./published-post-mutation.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const accountId = "a".repeat(26);
const channelId = "c".repeat(26);
const target = {
  id: "p".repeat(26),
  userId: accountId,
  channelId,
  rootId: null,
};
const serverUrl = "https://chat.example.test";
const requestedFile = "f".repeat(26);
const acceptedFile = "g".repeat(26);
const observedFile = "h".repeat(26);

afterEach(() => {
  ipc.mockReset();
  vi.restoreAllMocks();
});

function post(message: string, updateAt: number, fileIds?: string[]) {
  return {
    ...target,
    rootId: "",
    message,
    updateAt,
    editAt: updateAt,
    createAt: 1,
    deleteAt: 0,
    type: "",
    hashtags: "",
    isPinned: false,
    fileIds,
  };
}

function local(message: string, updateAt: number): LocalPost {
  const row = channelPostChange(channelId, target.id, post(message, updateAt));
  if (row.kind !== "save") throw Error("Expected a published post");
  const { kind, ...saved } = row;
  return saved;
}

function confirm<T>(body: T) {
  return { raw: Response.json(body), value: async () => body };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(
  failCommit = false,
  afterOwnCommit?: () => Promise<void>,
  beforeOwnWrite?: () => Promise<void>,
) {
  let saved: LocalPost | null = local("cached", 1);
  let deleted = false;
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "open_rest_connection":
        return 17;
      case "begin_published_post_history_change":
        await beforeOwnWrite?.();
        return 21;
      case "begin_channel_history_load":
        return 21;
      case "cancel_channel_history_load":
      case "close_rest_connection":
        return undefined;
      case "read_saved_post":
        return saved;
      case "store_channel_history_changes": {
        const [row] = (
          args as { changes: ReturnType<typeof channelPostChange>[] }
        ).changes;
        if (row.channelId !== channelId)
          return { kind: "applied", changes: [row], confirmed: [row.id] };
        if (row.kind === "remove") {
          deleted = true;
          saved = null;
          return { kind: "applied", changes: [row], confirmed: [row.id] };
        }
        if (!deleted && (!saved || row.updateAt > saved.updateAt)) saved = row;
        return {
          kind: "applied",
          confirmed: saved?.updateAt === row.updateAt ? [row.id] : [],
          changes: saved ? [{ ...saved, kind: "save" }] : [],
        };
      }
      case "store_published_post_history_change": {
        if (failCommit) throw "history_storage_unavailable";
        const row = (args as { change: ReturnType<typeof channelPostChange> })
          .change;
        if (row.kind === "save") {
          if (!deleted && (!saved || row.updateAt > saved.updateAt))
            saved = row;
          const result = saved
            ? { kind: "current", post: saved }
            : { kind: "unavailable" };
          await afterOwnCommit?.();
          return result;
        }
        saved = null;
        return { kind: "removed" };
      }
      default:
        throw Error(`Unexpected IPC: ${command}`);
    }
  });
  const account = await openAccountRestConnection(serverUrl, accountId);
  const updates: Array<{ changes: unknown; saved: Promise<LocalPost | null> }> =
    [];
  const unsubscribe = account.subscribeToChannelHistory(
    channelId,
    (_signal, changes) => {
      updates.push({
        changes,
        saved: account.readSavedPost(channelId, target.id),
      });
    },
  );
  onTestFinished(unsubscribe);
  return { account, updates };
}

test.each([true, false])(
  "checks the root of a foreign permalink reply before sending an edit (%s)",
  async (matches) => {
    const rootId = "r".repeat(26);
    const foreign = { ...target, userId: "b".repeat(26), rootId };
    ipc.mockImplementation(async (command, args) => {
      switch (command) {
        case "open_rest_connection":
          return 17;
        case "begin_published_post_history_change":
          return 21;
        case "read_saved_post":
          return null;
        case "begin_cached_post_observation":
          expect(args).toMatchObject({ postId: rootId });
          return 22;
        case "finish_cached_post_observation":
          return { kind: "uncached" };
        case "cancel_channel_history_load":
          return undefined;
        case "store_published_post_history_change":
          return {
            kind: "current",
            post: (args as { change: LocalPost }).change,
          };
        default:
          throw Error(command);
      }
    });
    const read = vi.spyOn(PostsApi.prototype, "getPost").mockResolvedValue({
      ...post("Root", 1),
      id: rootId,
      channelId: matches ? channelId : "d".repeat(26),
    });
    const write = vi
      .spyOn(PostsApi.prototype, "patchPostRaw")
      .mockImplementation(async () => {
        expect(read).toHaveBeenCalledOnce();
        return confirm({ ...post("Edited response", 2), ...foreign });
      });
    const account = await openAccountRestConnection(serverUrl, accountId);
    const result = account.editPublishedPostMessage(foreign, "Edited response");
    if (matches) {
      await expect(result).resolves.toMatchObject({
        id: foreign.id,
        message: "Edited response",
      });
      expect(write).toHaveBeenCalledOnce();
    } else {
      await expect(result).rejects.toThrow("did not confirm the thread root");
      expect(write).not.toHaveBeenCalled();
    }
  },
);

test("publishes a committed archive to the current reader after the event view closes", async () => {
  const started = deferred<void>();
  const receipt = deferred<void>();
  ipc.mockImplementation(async (command, args) => {
    if (command === "open_rest_connection") return 17;
    if (command === "begin_channel_history_load") return 21;
    if (command !== "store_channel_history_changes") throw Error(command);
    expect(args).toMatchObject({
      load: 21,
      changes: [],
      archived: [target.id],
    });
    started.resolve();
    await receipt.promise;
    return {
      kind: "applied",
      changes: [],
      confirmed: [],
      archived: [target.id],
    };
  });
  const account = await openAccountRestConnection(serverUrl, accountId);
  vi.spyOn(PostsApi.prototype, "getPost").mockRejectedValueOnce(
    new ResponseError(
      new Response(null, {
        status: 403,
        headers: { "First-Inaccessible-Post-Time": "1" },
      }),
    ),
  );
  const view = new AbortController();
  const read = account.applyChannelPostEvents(
    channelId,
    [{ kind: "edited", channelId, postId: target.id, rootId: null }],
    view.signal,
  );
  await started.promise;
  view.abort();
  const current = vi.fn();
  account.subscribeToChannelHistory(channelId, current);
  receipt.resolve();
  await expect(read).rejects.toBe(view.signal.reason);
  expect(current.mock.calls.map((call) => call[5])).toEqual([
    [{ kind: "body", postId: target.id }],
  ]);
});

test.each(["edited", "deleted"] as const)(
  "a delayed HTTP commit callback cannot publish after a newer %s event",
  async (kind) => {
    const committed = deferred<void>();
    const deliver = deferred<void>();
    const { account, updates } = await fixture(false, () => {
      committed.resolve();
      return deliver.promise;
    });
    const write = vi
      .spyOn(PostsApi.prototype, "patchPostRaw")
      .mockResolvedValue(confirm(post("first client", 2)));
    vi.spyOn(PostsApi.prototype, "getPost").mockResolvedValue(
      post("other client", 3),
    );
    const pending = account.editPublishedPostMessage(target, "first client");
    await committed.promise;
    await expect(
      account.readSavedPost(channelId, target.id),
    ).resolves.toMatchObject({
      message: "first client",
    });
    const observed = account.applyChannelPostEvents(
      channelId,
      [{ kind, channelId, postId: target.id, rootId: null }],
      new AbortController().signal,
    );
    const other = "h".repeat(26);
    const otherPost = "o".repeat(26);
    const anotherChannel = account.applyChannelPostEvents(
      other,
      [{ kind: "deleted", channelId: other, postId: otherPost, rootId: null }],
      new AbortController().signal,
    );
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenCalledWith(
        "begin_channel_history_load",
        expect.objectContaining({ channelId: other }),
      ),
    );
    const beforeDelivery = ipc.mock.calls.filter(
      ([method]) => method === "store_channel_history_changes",
    );
    deliver.resolve();
    await Promise.all([pending, observed]);
    expect(await anotherChannel).toMatchObject({ result: { kind: "applied" } });
    expect(beforeDelivery).toEqual([]);
    expect(updates.flatMap(({ changes }) => changes)).toEqual([
      expect.objectContaining({ kind: "save", message: "first client" }),
      kind === "edited"
        ? expect.objectContaining({ kind: "save", message: "other client" })
        : { kind: "remove", id: target.id, channelId },
    ]);
    expect(write).toHaveBeenCalledOnce();
  },
);

test("sends a signed reply's parent with its deletion to the same history transaction", async () => {
  const { account } = await fixture();
  const rootId = "r".repeat(26);
  await account.applyChannelPostEvents(
    channelId,
    [{ kind: "deleted", channelId, postId: target.id, rootId }],
    new AbortController().signal,
  );
  expect(ipc).toHaveBeenCalledWith(
    "store_channel_history_changes",
    expect.objectContaining({
      changes: [{ kind: "remove", id: target.id, channelId }],
      deletedReplyRoots: [rootId],
    }),
  );
});

test.each([
  { online: true, retry: false },
  { online: true, retry: true },
  { online: false, retry: false },
  { online: false, retry: true },
])(
  "refreshes the saved event count after own deletion without a socket (online $online, retry $retry)",
  async ({ online, retry }) => {
    const { account, updates } = await fixture();
    const ordinary = ipc.getMockImplementation();
    if (!ordinary) throw new Error("Missing history fixture");
    const rootId = "r".repeat(26);
    const eventRoot = {
      ...local("Renamed", 2),
      id: rootId,
      type: "system_displayname_change",
      threadSummaryObservation: "12",
      hasSavedEventReply: online || undefined,
    };
    const discussion = {
      threadSummaryObservation: "13",
      threadSummary: { replyCount: 1, lastReplyAt: 0, participantIds: null },
    };
    ipc.mockImplementation(async (command, args, options) => {
      if (command === "store_published_post_history_change" && retry)
        return { retry: 32 };
      if (
        command === "store_published_post_history_change" ||
        command === "retry_published_post_history_change"
      )
        return { kind: "removed", eventRoot };
      if (command === "begin_cached_post_observation") return 35;
      if (command === "finish_cached_post_observation")
        return { kind: "cached", changed: true, discussion };
      return ordinary(command, args, options);
    });
    vi.spyOn(PostsApi.prototype, "deletePostRaw").mockResolvedValue(
      confirm({ status: "OK" }),
    );
    const get = vi.spyOn(PostsApi.prototype, "getPost");
    if (online)
      get.mockResolvedValue({
        ...post("Renamed", 2),
        id: rootId,
        type: "system_displayname_change",
        replyCount: 1,
      });
    else get.mockRejectedValue(new Error("offline"));
    const deletion = account.deletePublishedPost({ ...target, rootId });
    if (!retry) await deletion;
    else {
      const failed = await deletion.catch(
        (error: ConfirmedPostHistoryError) => error,
      );
      if (!(failed instanceof ConfirmedPostHistoryError))
        throw Error("Expected storage retry");
      await expect(failed.retry?.apply()).resolves.toBe("applied");
    }
    expect(updates[0].changes).toEqual([
      { kind: "remove", id: target.id, channelId },
      { ...eventRoot, kind: "save", cachedProjection: true },
    ]);
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenCalledWith(
        "finish_cached_post_observation",
        expect.objectContaining({
          load: 35,
          observation: online
            ? expect.objectContaining({ eventReplyCount: 1 })
            : null,
        }),
      ),
    );
    expect(get).toHaveBeenCalledTimes(1);
    if (online)
      await vi.waitFor(() =>
        expect(updates[1]?.changes).toEqual([
          expect.objectContaining({
            id: rootId,
            ...discussion,
            kind: "save",
            cachedProjection: true,
          }),
        ]),
      );
    else expect(updates).toHaveLength(1);
  },
);

test("an edit and a deletion are stored before observers reread without any WebSocket event", async () => {
  const { account, updates } = await fixture();
  const put = vi
    .spyOn(PostsApi.prototype, "patchPostRaw")
    .mockResolvedValue(confirm(post("confirmed", 2)));
  const remove = vi
    .spyOn(PostsApi.prototype, "deletePostRaw")
    .mockResolvedValue(confirm({ status: "OK" }));
  await account.editPublishedPostMessage(target, "confirmed");
  expect(updates).toHaveLength(1);
  await expect(updates[0].saved).resolves.toMatchObject({
    message: "confirmed",
    updateAt: 2,
  });
  await account.deletePublishedPost(target);
  expect(updates).toHaveLength(2);
  await expect(updates[1].saved).resolves.toBeNull();
  expect(put).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
});

test.each([1, 2])(
  "a WebSocket read with updateAt %s publishes the persisted HTTP version",
  async (updateAt) => {
    const { account, updates } = await fixture();
    vi.spyOn(PostsApi.prototype, "patchPostRaw").mockResolvedValue(
      confirm(post("first client", 2)),
    );
    vi.spyOn(PostsApi.prototype, "getPost").mockResolvedValue(
      post("stale event body", updateAt),
    );
    await account.editPublishedPostMessage(target, "first client");
    const result = await account.applyChannelPostEvents(
      channelId,
      [{ kind: "edited", channelId, postId: target.id, rootId: null }],
      new AbortController().signal,
    );
    expect(result.changes).toEqual([
      expect.objectContaining({
        kind: "save",
        message: "first client",
        updateAt: 2,
      }),
    ]);
    expect(updates.at(-1)?.changes).toEqual([
      expect.objectContaining(
        updateAt === 1 ? { cachedProjection: true } : { kind: "save" },
      ),
    ]);
    expect(updates.flatMap(({ changes }) => changes)).toEqual([
      expect.objectContaining({ message: "first client" }),
      expect.objectContaining({ message: "first client" }),
    ]);
  },
);

test("only the typed address goes to native when a full LocalPost is supplied", async () => {
  const { account } = await fixture();
  const write = vi
    .spyOn(PostsApi.prototype, "patchPostRaw")
    .mockResolvedValue(confirm(post("confirmed", 2)));
  await account.editPublishedPostMessage(local("cached", 1), "confirmed");
  expect(ipc).toHaveBeenCalledWith("begin_published_post_history_change", {
    rid: 17,
    target,
  });
  await expect(
    account.editPublishedPostMessage({ ...target, rootId: "" }, "invalid root"),
  ).rejects.toThrow(TypeError);
  await expect(
    account.editPublishedPostMessage(
      { ...target, rootId: target.id },
      "invalid root",
    ),
  ).rejects.toThrow(TypeError);
  expect(write).toHaveBeenCalledOnce();
  expect(
    ipc.mock.calls.filter(
      ([method]) => method === "begin_published_post_history_change",
    ),
  ).toHaveLength(1);
});

test.each(["newer", "equal", "deleted"] as const)(
  "an edit confirmation never publishes the old response after a %s WebSocket observation",
  async (observed) => {
    const { account, updates } = await fixture();
    const winnerFile = observed === "equal" ? requestedFile : observedFile;
    const written = deferred<ReturnType<typeof post>>();
    const sent = deferred<void>();
    vi.spyOn(PostsApi.prototype, "patchPostRaw").mockImplementationOnce(
      async () => {
        sent.resolve();
        return confirm(await written.promise);
      },
    );
    vi.spyOn(PostsApi.prototype, "getPost").mockResolvedValue(
      post("other client", observed === "equal" ? 2 : 3, [winnerFile]),
    );
    const pending = account.editPublishedPostMessage(target, {
      message: "first client",
      fileIds: [requestedFile],
    });
    await sent.promise;
    await account.applyChannelPostEvents(
      channelId,
      [
        {
          kind: observed === "deleted" ? "deleted" : "edited",
          channelId,
          postId: target.id,
          rootId: null,
        },
      ],
      new AbortController().signal,
    );
    written.resolve(post("first client", 2, [requestedFile]));
    if (observed === "deleted") {
      await expect(pending).rejects.toMatchObject({
        name: "ConfirmedPostHistoryError",
      });
      expect(updates.flatMap(({ changes }) => changes)).toEqual([
        { kind: "remove", id: target.id, channelId },
      ]);
      await expect(
        account.readSavedPost(channelId, target.id),
      ).resolves.toBeNull();
    } else {
      const winner = {
        message: "other client",
        attachments: { fileIds: [winnerFile] },
      };
      await expect(pending).resolves.toMatchObject(winner);
      for (const { saved } of updates)
        await expect(saved).resolves.toMatchObject(winner);
      expect(updates.flatMap(({ changes }) => changes)).not.toContainEqual(
        expect.objectContaining({ message: "first client" }),
      );
    }
  },
);

test("the account holds the chosen IDs across its ticket and publishes the confirmed subset", async () => {
  const ticket = deferred<void>();
  const { account, updates } = await fixture(
    false,
    undefined,
    () => ticket.promise,
  );
  const write = vi
    .spyOn(PostsApi.prototype, "patchPostRaw")
    .mockResolvedValue(confirm(post("confirmed", 2, [acceptedFile])));
  const fileIds = [requestedFile, acceptedFile];
  const pending = account.editPublishedPostMessage(target, {
    message: "chosen",
    fileIds,
  });
  fileIds.splice(0, fileIds.length);
  ticket.resolve();
  const confirmed = {
    message: "confirmed",
    attachments: { fileIds: [acceptedFile] },
  };
  await expect(pending).resolves.toMatchObject(confirmed);
  expect(write).toHaveBeenCalledExactlyOnceWith(
    {
      postId: target.id,
      patchPostRequest: {
        message: "chosen",
        fileIds: [requestedFile, acceptedFile],
      },
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(updates).toHaveLength(1);
  await expect(updates[0].saved).resolves.toMatchObject(confirmed);
});

test("a confirmed edit that cannot be saved can be distinguished from loss of the HTTP response", async () => {
  const { account, updates } = await fixture(true);
  const interrupted = new Error("Response lost");
  const write = vi
    .spyOn(PostsApi.prototype, "patchPostRaw")
    .mockResolvedValueOnce(confirm(post("confirmed", 2)))
    .mockRejectedValueOnce(interrupted);
  await expect(
    account.editPublishedPostMessage(target, "confirmed"),
  ).rejects.toMatchObject({
    name: "ConfirmedPostHistoryError",
    cause: "history_storage_unavailable",
  });
  expect(write).toHaveBeenCalledTimes(1);
  expect(updates).toEqual([]);
  await expect(
    account.editPublishedPostMessage(target, "another edit"),
  ).rejects.toBe(interrupted);
  expect(write).toHaveBeenCalledTimes(2);
  expect(
    ipc.mock.calls.filter(
      ([method]) => method === "store_published_post_history_change",
    ),
  ).toHaveLength(1);
  expect(
    ipc.mock.calls.filter(
      ([method]) => method === "cancel_channel_history_load",
    ),
  ).toHaveLength(2);
  await expect(
    account.readSavedPost(channelId, target.id),
  ).resolves.toMatchObject({ message: "cached" });
});

test("after a confirmed deletion, local storage can be retried without another DELETE or a new target", async () => {
  const { account, updates } = await fixture();
  const transport = ipc.getMockImplementation();
  let stillFailing = true;
  ipc.mockImplementation(async (command, args) => {
    if (command === "store_published_post_history_change") return { retry: 32 };
    if (command === "retry_published_post_history_change") {
      if (stillFailing) return { retry: 32 };
      return transport?.("store_published_post_history_change", {
        change: { kind: "remove", channelId, id: target.id },
      });
    }
    return transport?.(command, args);
  });
  const remove = vi
    .spyOn(PostsApi.prototype, "deletePostRaw")
    .mockResolvedValue(confirm({ status: "OK" }));
  const failed = await account
    .deletePublishedPost(target)
    .catch((error) => error);
  expect(failed).toBeInstanceOf(ConfirmedPostHistoryError);
  const retry = (failed as ConfirmedPostHistoryError).retry;
  expect(retry).toBeDefined();
  const cancelled = AbortSignal.abort(
    new Error("left the confirmation window"),
  );
  await expect(retry?.apply(cancelled)).rejects.toBe(cancelled.reason);
  await expect(retry?.apply()).rejects.toMatchObject({
    name: "ConfirmedPostHistoryError",
    cause: "history_storage_unavailable",
    retry,
  });
  expect(updates).toEqual([]);
  expect(await account.readSavedPost(channelId, target.id)).toMatchObject({
    message: "cached",
  });
  stillFailing = false;
  await expect(retry?.apply()).resolves.toBe("applied");
  expect(updates).toHaveLength(1);
  await expect(updates[0].saved).resolves.toBeNull();
  expect(remove).toHaveBeenCalledOnce();
  expect(
    ipc.mock.calls.filter(
      ([command]) => command === "retry_published_post_history_change",
    ),
  ).toEqual([
    ["retry_published_post_history_change", { rid: 17, load: 32 }],
    ["retry_published_post_history_change", { rid: 17, load: 32 }],
  ]);
});

test.each(["discarded", "superseded", "terminal storage"] as const)(
  "the local delete permission ends when it is %s",
  async (state) => {
    const { account, updates } = await fixture();
    const transport = ipc.getMockImplementation();
    let active = true;
    ipc.mockImplementation(async (command, args) => {
      if (command === "store_published_post_history_change")
        return { retry: 32 };
      if (command === "cancel_channel_history_load") {
        expect(args).toEqual({ rid: 17, load: 32 });
        active = false;
        return undefined;
      }
      if (command === "retry_published_post_history_change") {
        if (!active) throw "unknown_history_load";
        active = false;
        if (state === "terminal storage") throw "history_storage_unavailable";
        return { kind: "unavailable" };
      }
      return transport?.(command, args);
    });
    const remove = vi
      .spyOn(PostsApi.prototype, "deletePostRaw")
      .mockResolvedValue(confirm({ status: "OK" }));
    const failed = await account
      .deletePublishedPost(target)
      .catch((error) => error);
    const retry = (failed as ConfirmedPostHistoryError).retry;
    expect(retry).toBeDefined();
    if (state === "discarded") await retry?.dispose();
    if (state === "terminal storage") {
      await expect(retry?.apply()).rejects.toMatchObject({
        cause: "history_storage_unavailable",
        retry: undefined,
      });
    } else {
      await expect(retry?.apply()).resolves.toBe("unavailable");
    }
    expect(updates).toEqual([]);
    expect(remove).toHaveBeenCalledOnce();
  },
);

test.each(["forbidden", "not found", "response lost"])(
  "a %s response never grants a local deletion permission",
  async (reason) => {
    const { account } = await fixture();
    const failed = new Error(reason);
    const remove = vi
      .spyOn(PostsApi.prototype, "deletePostRaw")
      .mockRejectedValue(failed);
    await expect(account.deletePublishedPost(target)).rejects.toBe(failed);
    expect(ipc.mock.calls.map(([method]) => method)).not.toContain(
      "store_published_post_history_change",
    );
    expect(remove).toHaveBeenCalledOnce();
  },
);

test("a response with a different address never reaches SQLite", async () => {
  const { account, updates } = await fixture();
  vi.spyOn(PostsApi.prototype, "patchPostRaw").mockResolvedValue(
    confirm({ ...post("wrong thread", 2), rootId: "r".repeat(26) }),
  );
  await expect(
    account.editPublishedPostMessage(target, { message: "reply", fileIds: [] }),
  ).rejects.toThrow("different published post");
  expect(ipc.mock.calls.map(([method]) => method)).not.toContain(
    "store_published_post_history_change",
  );
  expect(updates).toEqual([]);
});

test("a committed own post publishes its caller signal and the same caller can cancel its transport", async () => {
  const { account } = await fixture();
  const observed = vi.fn();
  const stop = account.subscribeToChannelHistory(channelId, observed);
  try {
    const start = deferred<AbortSignal>();
    const answer =
      deferred<ReturnType<typeof confirm<ReturnType<typeof post>>>>();
    const patch = vi
      .spyOn(PostsApi.prototype, "patchPostRaw")
      .mockResolvedValueOnce(confirm(post("from the caller", 2)))
      .mockImplementationOnce(async (_body, options) => {
        if (!options || typeof options === "function" || !options.signal)
          throw Error("Missing transport signal");
        start.resolve(options.signal);
        return answer.promise;
      });
    const origin = new AbortController();
    await account.editPublishedPostMessage(
      target,
      "from the caller",
      origin.signal,
    );
    expect(observed).toHaveBeenCalledExactlyOnceWith(
      origin.signal,
      [expect.objectContaining({ message: "from the caller" })],
      undefined,
    );
    const cancelled = new AbortController();
    const pending = account.editPublishedPostMessage(
      target,
      "cancelled request",
      cancelled.signal,
    );
    const transport = await start.promise;
    expect(transport).not.toBe(cancelled.signal);
    cancelled.abort("cancelled");
    expect(transport.aborted).toBe(true);
    answer.resolve(confirm(post("cancelled request", 3)));
    await expect(pending).rejects.toBe("cancelled");
    expect(observed).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    await account.close();
  }
});

test("an edit committed before its caller leaves still updates the other readers", async () => {
  const stored = deferred<void>();
  const receipt = deferred<void>();
  const { account, updates } = await fixture(false, () => {
    stored.resolve();
    return receipt.promise;
  });
  vi.spyOn(PostsApi.prototype, "patchPostRaw").mockResolvedValue(
    confirm(post("edited", 3)),
  );
  const caller = new AbortController();
  const editing = account.editPublishedPostMessage(
    target,
    "edited",
    caller.signal,
  );
  await stored.promise;
  caller.abort("left the pane");
  receipt.resolve();
  await expect(editing).rejects.toBe(caller.signal.reason);
  expect(updates.map((update) => update.changes)).toEqual([
    [expect.objectContaining({ message: "edited" })],
  ]);
});
