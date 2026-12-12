import { afterEach, expect, test, vi } from "vitest";
import {
  createComposerFileWorkspace,
  type DraftFile,
} from "./composer-file-workspace.ts";
import { openDraftEditor } from "./draft-editor.ts";

type Native = Awaited<
  ReturnType<Parameters<typeof createComposerFileWorkspace>[0]>
>;
const channel = { channelId: "a".repeat(26) };
const thread = { ...channel, rootId: "c".repeat(26) };
const other = { channelId: "b".repeat(26) };
const allowed = { kind: "allowed", maxFileBytes: "100" } as const;

const selected: DraftFile = {
  id: "file-on-device",
  document: { name: "report.txt", size: "100", mimeType: "text/plain" },
  upload: { kind: "selected" },
};
const reading: DraftFile = {
  ...selected,
  upload: { kind: "reading", bytesRead: "50", length: "100" },
};
const failed: DraftFile = {
  ...selected,
  upload: {
    kind: "failed",
    failure: { kind: "transport", canRetry: true, status: null },
  },
};
const ready: DraftFile = {
  ...selected,
  upload: {
    kind: "ready",
    id: "file-on-server",
    name: "report.txt",
    size: "100",
  },
};

function fixture() {
  const native = {
    readDraftCollection: vi.fn<Native["readDraftCollection"]>(),
    readWorkingDraft: vi.fn<Native["readWorkingDraft"]>(),
    readWorkingDrafts: vi.fn<Native["readWorkingDrafts"]>(),
    adoptWorkingServerDraft: vi.fn<Native["adoptWorkingServerDraft"]>(),
    clearWorkingDraft: vi.fn<Native["clearWorkingDraft"]>(),
    removeRetainedWorkingDraftFile:
      vi.fn<Native["removeRetainedWorkingDraftFile"]>(),
    choose: vi
      .fn<Native["choose"]>()
      .mockResolvedValue([{ kind: "added", file: selected }]),
    startUpload: vi.fn<Native["startUpload"]>().mockResolvedValue(reading),
    read: vi
      .fn<Native["read"]>()
      .mockResolvedValue({ files: [reading], channelDenial: null }),
    remove: vi.fn<Native["remove"]>().mockResolvedValue(undefined),
    close: vi.fn<Native["close"]>().mockResolvedValue(undefined),
    stage: vi.fn<Native["stage"]>(),
    submit: vi.fn<Native["submit"]>(),
    confirmUploadPolicy: vi.fn<Native["confirmUploadPolicy"]>(),
    openEdit: vi.fn<Native["openEdit"]>(),
    scheduleDraft: vi.fn<Native["scheduleDraft"]>(),
    verifyScheduleAttempt: vi.fn<Native["verifyScheduleAttempt"]>(),
  };
  const background = vi.fn();
  const space = createComposerFileWorkspace(
    async () => native,
    background,
    "t".repeat(26),
  );
  return { space, native, background };
}

afterEach(() => vi.useRealTimers());

test("revalidates an existing selection on return without clearing current chips during the read", async () => {
  const { space, native } = fixture();
  const draft = space.draft(channel);
  native.read.mockResolvedValue({ files: [ready], channelDenial: null });
  await draft.choose(allowed);
  const observer = { visible: () => true, notify: vi.fn() };
  const stop = draft.observe("Design", observer);
  await vi.waitFor(() => expect(draft.snapshot().busy).toBe(false));
  stop();
  expect(space.hasUnsentAttachments()).toBe(true);
  expect(space.hasDraftFiles(other)).toBe(false);
  const check = deferred<Awaited<ReturnType<Native["read"]>>>();
  native.read.mockReturnValueOnce(check.promise);
  const count = native.read.mock.calls.length;
  const reopened = draft.observe("Design", observer);
  expect(draft.snapshot().files).toEqual([ready]);
  await vi.waitFor(() => expect(native.read).toHaveBeenCalledTimes(count + 1));
  expect(draft.snapshot().files).toEqual([ready]);
  check.resolve({ files: [ready], channelDenial: null });
  await vi.waitFor(() => expect(draft.snapshot().busy).toBe(false));
  expect(draft.snapshot().files).toEqual([ready]);
  expect(observer.notify).not.toHaveBeenCalled();
  reopened();

  native.read.mockResolvedValue({ files: [], channelDenial: null });
  const afterRejoining = draft.observe("Design", observer);
  expect(draft.prepareSubmission()).toBeUndefined();
  await vi.waitFor(() => expect(draft.snapshot().files).toEqual([]));
  expect(native.startUpload).toHaveBeenCalledOnce();
  afterRejoining();
  space.close();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("polls a hidden draft in the same workspace and announces its failure only with its place", async () => {
  vi.useFakeTimers();
  const { space, native, background } = fixture();
  const draft = space.draft(channel);
  const notice = vi.fn();
  const leave = draft.observe("Design", {
    visible: () => true,
    notify: notice,
  });
  expect(await draft.choose(allowed)).toBe(true);
  leave();
  expect(space.draft(other).snapshot().files).toEqual([]);
  expect(space.draft(thread).snapshot().files).toEqual([]);
  native.read.mockResolvedValue({ files: [failed], channelDenial: null });
  await vi.advanceTimersByTimeAsync(150);
  expect(background).toHaveBeenCalledExactlyOnceWith(channel, "Design", [
    failed,
  ]);
  expect(notice).not.toHaveBeenCalled();
  expect(space.draft(channel)).toBe(draft);
  expect(draft.snapshot().files).toEqual([failed]);
  expect(draft.prepareSubmission()).toBeUndefined();
  expect(native.startUpload).toHaveBeenCalledTimes(1);
  space.close();
  await vi.runAllTimersAsync();
  expect(native.close).toHaveBeenCalledOnce();
});

test("passes the selected native IDs and preserves them when the text revision is stale", async () => {
  const { space, native } = fixture();
  const draft = space.draft(thread);
  native.read.mockResolvedValue({ files: [ready], channelDenial: null });
  const result = {
    kind: "notStaged",
    draft: { message: "changed", revision: "2" },
  } as const;
  native.submit.mockResolvedValue(result);
  await draft.choose(allowed);
  await expect(draft.prepareSubmission()?.("1", () => true)).resolves.toEqual(
    result,
  );
  expect(native.submit).toHaveBeenCalledExactlyOnceWith(thread, "1", [
    selected.id,
  ]);
  expect(draft.snapshot().files).toEqual([ready]);
  space.close();
});

test.each(["deleted", "forbidden", "queued"] as const)(
  "attachment submission follows the native handoff boundary (%s)",
  async (when) => {
    const { space, native } = fixture();
    const files = space.draft(thread);
    const original = { message: "  My reply 🐻\n", revision: "1" };
    const storage = {
      readDraft: vi.fn().mockResolvedValue(original),
      saveDraft: vi.fn(),
      submitDraft: vi.fn(),
    };
    const owner = new AbortController();
    const enteredQueue = deferred<void>();
    const receipt = deferred<Awaited<ReturnType<Native["submit"]>>>();
    native.read.mockResolvedValue({ files: [ready], channelDenial: null });
    native.submit.mockImplementation(() => {
      enteredQueue.resolve();
      return receipt.promise;
    });
    await files.choose(allowed);
    const editor = await openDraftEditor(storage, thread);
    const prepared = await editor.prepareSubmission(
      owner.signal,
      files.prepareSubmission(),
    );
    if (!prepared) throw Error("The reply with files did not prepare");
    const submitting = prepared.submitPost();
    if (when === "queued") await enteredQueue.promise;
    owner.abort(when);
    const published = { id: "accepted-post", message: original.message };
    const completion = Promise.resolve({
      kind: "accepted" as const,
      post: published,
      matched: true,
    });
    const confirmed = {
      kind: "sending" as const,
      draft: { message: "", revision: "2", clearedBySubmission: true },
      post: {
        ...thread,
        pendingId: "queued",
        sequence: 1,
        message: original.message,
        createdAt: 1,
        previousLogin: false,
        confirmedPostId: null,
        attempt: 1,
        files: [{ id: "file-on-server", name: ready.document.name, size: 100 }],
        refusal: null,
      },
      completion,
    };
    receipt.resolve(confirmed);
    if (when === "queued") {
      const sent = await submitting;
      expect(sent).toBe(confirmed);
      await expect(completion).resolves.toMatchObject({ post: published });
      expect(native.submit).toHaveBeenCalledExactlyOnceWith(thread, "1", [
        selected.id,
      ]);
      expect(editor.getSnapshot().message).toBe("");
      expect(files.snapshot().files).toEqual([]);
    } else {
      await expect(submitting).resolves.toEqual({ kind: "unchanged" });
      expect(native.submit).not.toHaveBeenCalled();
      expect(storage.submitDraft).not.toHaveBeenCalled();
      expect(editor.getSnapshot().message).toBe(original.message);
      expect(files.snapshot().files).toEqual([ready]);
    }
    space.close();
  },
);

test("closing a team discards a late chooser result without starting a transfer", async () => {
  const { space, native } = fixture();
  const shown = deferred<void>();
  const picker = deferred<Awaited<ReturnType<Native["choose"]>>>();
  native.choose.mockImplementationOnce(() => {
    shown.resolve();
    return picker.promise;
  });
  const pending = space.draft(channel).choose(allowed);
  await shown.promise;
  space.close();
  picker.resolve([{ kind: "added", file: selected }]);
  await expect(pending).resolves.toBe(false);
  expect(native.close).toHaveBeenCalledOnce();
  expect(native.startUpload).not.toHaveBeenCalled();
  expect(native.read).not.toHaveBeenCalled();
});

test("observes a started file when another selected file fails to start", async () => {
  vi.useFakeTimers();
  const { space, native } = fixture();
  const second = { ...selected, id: "second-file" };
  const ongoing = { ...reading, id: second.id };
  const delivered = { ...ready, id: second.id };
  native.choose.mockResolvedValue([
    { kind: "added", file: selected },
    { kind: "added", file: second },
  ]);
  native.startUpload.mockRejectedValueOnce("ipc_interrupted");
  native.startUpload.mockResolvedValueOnce(ongoing);
  native.read.mockResolvedValue({
    files: [selected, ongoing],
    channelDenial: null,
  });
  const draft = space.draft(channel);
  await draft.choose(allowed);
  expect(draft.snapshot().files).toEqual([selected, ongoing]);
  native.read.mockResolvedValue({
    files: [selected, delivered],
    channelDenial: null,
  });
  await vi.advanceTimersByTimeAsync(150);
  expect(draft.snapshot().files).toEqual([selected, delivered]);
  expect(native.startUpload).toHaveBeenCalledTimes(2);
  expect(draft.prepareSubmission()).toBeUndefined();
  native.read.mockResolvedValue({
    files: [ready, delivered],
    channelDenial: null,
  });
  await draft.retry(selected, allowed);
  expect(native.startUpload).toHaveBeenNthCalledWith(
    3,
    channel,
    selected.id,
    allowed,
  );
  expect(draft.prepareSubmission()).toBeTypeOf("function");
  space.close();
});

test("a failed snapshot read pauses polling until a supported resync", async () => {
  vi.useFakeTimers();
  const { space, native } = fixture();
  const draft = space.draft(channel);
  await draft.choose(allowed);
  native.read.mockRejectedValueOnce("ipc_interrupted");
  await vi.advanceTimersByTimeAsync(150);
  expect(draft.snapshot()).toMatchObject({
    files: [reading],
    syncFailed: "syncFailed",
  });
  await vi.advanceTimersByTimeAsync(1500);
  expect(native.read).toHaveBeenCalledTimes(2);
  native.read.mockResolvedValue({ files: [ready], channelDenial: null });
  await draft.resync();
  expect(draft.snapshot()).toMatchObject({ files: [ready], syncFailed: null });
  expect(draft.prepareSubmission()).toBeTypeOf("function");
  expect(native.startUpload).toHaveBeenCalledExactlyOnceWith(
    channel,
    selected.id,
    allowed,
  );
  space.close();
});

test.each(["acknowledged", "lost"])(
  "recovers a %s start after its first snapshot read failed",
  async (start) => {
    vi.useFakeTimers();
    const { space, native } = fixture();
    if (start === "lost")
      native.startUpload.mockRejectedValueOnce("ipc_interrupted");
    native.read.mockRejectedValueOnce("ipc_interrupted");
    const draft = space.draft(channel);
    const notice = vi.fn();
    const beforePublish = vi.fn(() => {
      expect(draft.snapshot()).toMatchObject({
        busy: true,
        files: [],
        syncFailed: "syncFirstFailed",
      });
    });
    draft.observe("Design", {
      visible: () => true,
      notify: notice,
      beforeResyncPublish: beforePublish,
    });
    expect(await draft.choose(allowed)).toBe(false);
    expect(draft.snapshot()).toMatchObject({
      files: [],
      syncFailed: "syncFirstFailed",
    });
    expect(draft.prepareSubmission()).toBeUndefined();
    await expect(draft.choose(allowed)).resolves.toBe(false);
    await expect(draft.retry(selected, allowed)).resolves.toBe(false);
    await expect(draft.remove(selected)).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(1500);
    expect(native.read).toHaveBeenCalledOnce();
    expect(native.choose).toHaveBeenCalledOnce();
    expect(native.remove).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledExactlyOnceWith({ kind: "syncFirstFailed" });

    native.read.mockRejectedValueOnce("ipc_interrupted");
    await draft.resync();
    expect(beforePublish).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledTimes(2);
    expect(draft.prepareSubmission()).toBeUndefined();

    native.read.mockResolvedValue({ files: [ready], channelDenial: null });
    await draft.resync();
    expect(beforePublish).toHaveBeenCalledOnce();
    expect(draft.snapshot()).toMatchObject({
      files: [ready],
      busy: false,
      syncFailed: null,
    });
    expect(draft.prepareSubmission()).toBeTypeOf("function");
    expect(native.read).toHaveBeenCalledTimes(3);
    expect(native.startUpload).toHaveBeenCalledExactlyOnceWith(
      channel,
      selected.id,
      allowed,
    );
    expect(native.submit).not.toHaveBeenCalled();
    space.close();
  },
);

test("a native 403 reaches both editors of the affected channel", async () => {
  const { space, native } = fixture();
  const post = space.draft(channel);
  const reply = space.draft(thread);
  const peer = space.draft(other);
  const denied: DraftFile = {
    ...selected,
    upload: {
      kind: "failed",
      failure: { kind: "permissionDenied", canRetry: false, status: 403 },
    },
  };
  native.read.mockResolvedValue({
    files: [denied],
    channelDenial: { revision: "observed", status: 403 },
  });
  await reply.choose(allowed);
  expect(post.snapshot().denied).toBe(true);
  expect(reply.snapshot()).toMatchObject({ denied: true, files: [denied] });
  expect(peer.snapshot().denied).toBe(false);
  expect(reply.prepareSubmission()).toBeUndefined();
  space.close();
});

test("announces a repeated failure for the explicitly retried file once", async () => {
  const { space, native } = fixture();
  const draft = space.draft(channel);
  const notice = vi.fn();
  draft.observe("Design", { visible: () => true, notify: notice });
  native.startUpload.mockResolvedValue(failed);
  native.read.mockResolvedValue({ files: [failed], channelDenial: null });
  await draft.choose(allowed);
  notice.mockClear();

  expect(await draft.retry(failed, allowed)).toBe(false);
  await draft.poll();
  expect(notice).toHaveBeenCalledExactlyOnceWith({
    kind: "failed",
    files: [failed],
  });

  native.read.mockRejectedValueOnce("ipc_interrupted");
  expect(await draft.retry(failed, allowed)).toBe(false);
  await draft.resync();
  await draft.poll();
  expect(notice.mock.calls.flat()).toEqual([
    { kind: "failed", files: [failed] },
    { kind: "syncFailed" },
    { kind: "failed", files: [failed] },
  ]);
  expect(native.startUpload).toHaveBeenCalledTimes(3);
  space.close();
});

test("announces a mixed snapshot as one outcome with both files", async () => {
  const { space, native, background } = fixture();
  const uploaded = { ...ready, id: "second-file" };
  const draft = space.draft(channel);
  const notice = vi.fn();
  draft.observe("Design", { visible: () => true, notify: notice });
  native.choose.mockResolvedValue([
    { kind: "added", file: selected },
    { kind: "added", file: { ...selected, id: uploaded.id } },
  ]);
  native.read.mockResolvedValue({
    files: [failed, uploaded],
    channelDenial: null,
  });
  await draft.choose(allowed);
  await draft.poll();
  expect(notice).toHaveBeenCalledExactlyOnceWith({
    kind: "mixed",
    ready: [uploaded],
    failed: [failed],
  });
  expect(background).not.toHaveBeenCalled();
  space.close();
});

test("closing a team releases its active native workspace and stops polling", async () => {
  vi.useFakeTimers();
  const { space, native } = fixture();
  await space.draft(channel).choose(allowed);
  space.close();
  await vi.advanceTimersByTimeAsync(1500);
  expect(native.close).toHaveBeenCalledOnce();
  expect(native.read).toHaveBeenCalledOnce();
});

test("adoption passes the shown revision and ordered selection on the same native workspace", async () => {
  const { space, native } = fixture();
  const signal = new AbortController().signal;
  const version = "f".repeat(64);
  const shown: Awaited<ReturnType<Native["readWorkingDraft"]>> = {
    kind: "address",
    server: { kind: "available" },
    draft: {
      origin: "local",
      local: { message: "This device", revision: "observed-revision" },
      serverDraft: {
        userId: "u".repeat(26),
        channelId: thread.channelId,
        rootId: thread.rootId,
        message: "Another device",
        fileIds: ["s".repeat(26)],
        createAt: 100,
        updateAt: 200,
      },
      serverVersion: version,
      serverAdoption: { kind: "ready", fileCount: 0 },
      serverComparison: null,
    },
    files: [selected, { ...ready, id: "another-device-file" }],
  };
  native.readWorkingDraft.mockResolvedValue(shown);
  native.adoptWorkingServerDraft.mockResolvedValue({ kind: "conflict" });

  const read = await space.readWorkingDraft(thread, signal);
  await expect(
    space.adoptWorkingServerDraft(thread, read, signal),
  ).resolves.toEqual({
    kind: "conflict",
  });
  expect(native.readWorkingDraft).toHaveBeenCalledExactlyOnceWith(
    "t".repeat(26),
    thread,
  );
  expect(native.adoptWorkingServerDraft).toHaveBeenCalledExactlyOnceWith(
    "t".repeat(26),
    thread,
    "observed-revision",
    version,
    [selected.id, "another-device-file"],
  );
  expect(native.read).not.toHaveBeenCalled();
  space.close();
});

test.each([false, true])(
  "cancelling paste at upload startup restores the prior selection (existing file: %s)",
  async (existing) => {
    const { space, native } = fixture();
    const draft = space.draft(channel);
    if (existing) {
      native.read.mockResolvedValueOnce({
        files: [{ ...ready, id: "previous" }],
        channelDenial: null,
      });
      await draft.choose(allowed);
      native.startUpload.mockClear();
    }
    native.choose.mockResolvedValue([{ kind: "added", file: selected }]);
    const paste = new AbortController();
    const starting = deferred<void>();
    const finish = deferred<void>();
    native.startUpload.mockImplementationOnce(async () => {
      starting.resolve();
      await finish.promise;
      return reading;
    });
    const receiver = { revision: "saved-revision" };
    const choosing = draft.choose(allowed, {
      images: [new File(["sample"], "sample.png")],
      signal: paste.signal,
      receiver,
    });
    await starting.promise;
    expect(draft.hasSelection()).toBe(true);
    paste.abort();
    expect(draft.hasSelection()).toBe(existing);
    finish.resolve();
    expect(await choosing).toBe(false);
    expect(native.startUpload).toHaveBeenCalledExactlyOnceWith(
      channel,
      selected.id,
      allowed,
      receiver,
    );
    expect(native.remove).toHaveBeenCalledExactlyOnceWith(channel, selected.id);
    expect(draft.hasSelection()).toBe(existing);
    space.close();
  },
);

test("a draft replacement cancels clipboard selection before native removal finishes", async () => {
  const { space, native } = fixture();
  const draft = space.draft(channel);
  const removing = deferred<void>();
  const finish = deferred<void>();
  native.startUpload.mockRejectedValueOnce("cancelled");
  native.remove.mockImplementationOnce(async () => {
    removing.resolve();
    await finish.promise;
  });
  const result = draft.choose(allowed, {
    images: [new File(["sample"], "sample.png")],
    receiver: { revision: "saved-revision" },
  });
  await removing.promise;
  expect(draft.hasSelection()).toBe(false);
  finish.resolve();
  expect(await result).toBe(false);
  space.close();
});

test("denial at paste upload startup removes the batch and preserves prior attachments", async () => {
  const { space, native } = fixture();
  const draft = space.draft(channel);
  const existing = { ...ready, id: "previous" };
  const sibling = { ...selected, id: "second-paste" };
  native.choose.mockResolvedValue([
    { kind: "added", file: selected },
    { kind: "added", file: sibling },
    { kind: "tooLarge", document: { ...selected.document, size: "101" } },
  ]);
  native.startUpload.mockResolvedValueOnce(reading).mockResolvedValueOnce({
    ...sibling,
    upload: {
      kind: "failed",
      failure: { kind: "permissionDenied", canRetry: false, status: 403 },
    },
  });
  native.read.mockResolvedValue({
    files: [existing],
    channelDenial: { revision: "observed", status: 403 },
  });
  expect(
    await draft.choose(allowed, {
      images: [1, 1, 101].map(
        (size) =>
          new File([new Uint8Array(size)], "img.png", { type: "image/png" }),
      ),
    }),
  ).toBe(false);
  expect(native.remove.mock.calls).toEqual([
    [channel, selected.id],
    [channel, sibling.id],
  ]);
  expect(draft.snapshot()).toMatchObject({
    denied: true,
    files: [existing],
    notice: null,
  });
  space.close();
});

test.each(["ipc_interrupted", "cancelled"])(
  "a failed paste rollback (%s) and failed read keep the restart guard until recovery",
  async (failure) => {
    const { space, native } = fixture();
    const draft = space.draft(channel);
    native.startUpload.mockRejectedValueOnce("cancelled");
    native.remove.mockRejectedValueOnce(failure);
    native.read.mockRejectedValueOnce("ipc_interrupted");
    expect(
      await draft.choose(allowed, {
        images: [new File(["image"], "photo.png")],
        receiver: { revision: "saved" },
      }),
    ).toBe(false);
    expect(native.remove).toHaveBeenCalledExactlyOnceWith(channel, selected.id);
    expect(space.hasUnsentAttachments()).toBe(true);
    expect(draft.snapshot().syncFailed).toBe("syncFirstFailed");
    native.read.mockResolvedValueOnce({ files: [], channelDenial: null });
    await draft.resync();
    expect(space.hasUnsentAttachments()).toBe(false);
    expect(draft.hasSelection()).toBe(false);
    space.close();
  },
);

test("a failed paste snapshot retains the restart guard after the paste scope ends", async () => {
  const { space, native } = fixture();
  const draft = space.draft(channel);
  const paste = new AbortController();
  native.read.mockRejectedValueOnce("ipc_interrupted");
  expect(
    await draft.choose(allowed, {
      images: [new File(["image"], "photo.png")],
      signal: paste.signal,
      receiver: { revision: "saved" },
    }),
  ).toBe(false);
  paste.abort();
  expect(draft.snapshot().syncFailed).toBe("syncFirstFailed");
  expect(native.remove).not.toHaveBeenCalled();
  expect(space.hasUnsentAttachments()).toBe(true);
  expect(draft.hasSelection()).toBe(true);
  native.read.mockResolvedValueOnce({ files: [], channelDenial: null });
  await draft.resync();
  expect(space.hasUnsentAttachments()).toBe(false);
  expect(draft.hasSelection()).toBe(false);
  space.close();
});

test.each(["focus changed", "draft changed"])(
  "the paste receiver owns the final attachment snapshot: %s",
  async (reason) => {
    const { space, native } = fixture();
    const draft = space.draft(channel);
    const paste = new AbortController();
    const readingSnapshot = deferred<void>();
    const finish = deferred<void>();
    const receiver = { revision: "saved-revision" };
    native.read.mockImplementationOnce(async () => {
      readingSnapshot.resolve();
      await finish.promise;
      if (reason === "draft changed") throw "cancelled";
      return { files: [reading], channelDenial: null };
    });
    const result = draft.choose(allowed, {
      images: [new File(["image"], "photo.png")],
      signal: paste.signal,
      receiver,
    });
    await readingSnapshot.promise;
    expect(native.read).toHaveBeenCalledWith(channel, receiver);
    if (reason === "focus changed") paste.abort();
    finish.resolve();
    expect(await result).toBe(false);
    expect(native.remove).toHaveBeenCalledExactlyOnceWith(channel, selected.id);
    expect(draft.snapshot().files).toEqual([]);
    expect(draft.hasSelection()).toBe(false);
    space.close();
  },
);
