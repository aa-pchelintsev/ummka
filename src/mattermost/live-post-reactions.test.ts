import { afterEach, expect, test, vi } from "vitest";
import { isAndroid } from "../build-platform.ts";
import { queueLiveReactionReads } from "./live-post-reactions.ts";

const root = { channelId: "c".repeat(26), postId: "r".repeat(26) };
const reply = { ...root, postId: "p".repeat(26) };
afterEach(() => vi.useRealTimers());

test("a burst coalesces by post and permits just one follow-up behind a running read", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const scope = new AbortController();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = vi
    .fn<Parameters<typeof queueLiveReactionReads>[0]>()
    .mockResolvedValue(undefined)
    .mockReturnValueOnce(pending);
  const queue = queueLiveReactionReads(read, owner.signal);
  for (let i = 0; i < 80; i++) queue([root], scope.signal);
  await vi.runAllTimersAsync();
  expect(read.mock.calls.map(([address]) => address)).toEqual([root]);
  for (let i = 0; i < 70; i++) queue([root, reply], scope.signal);
  await vi.runAllTimersAsync();
  expect(read.mock.calls.map(([address]) => address)).toEqual([root, reply]);
  release();
  await vi.runAllTimersAsync();
  expect(read.mock.calls.map(([address]) => address)).toEqual([
    root,
    reply,
    root,
  ]);
});

test("a queued visit that is closed sends nothing, and closing the owner aborts active work", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const old = new AbortController();
  const current = new AbortController();
  let operation: AbortSignal | undefined;
  const read = vi
    .fn<Parameters<typeof queueLiveReactionReads>[0]>()
    .mockImplementation(async (_address, signal) => {
      operation = signal;
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    });
  const queue = queueLiveReactionReads(read, owner.signal);
  queue([root], old.signal);
  old.abort();
  queue([reply], current.signal);
  await vi.runAllTimersAsync();
  expect(read.mock.calls.map(([address]) => address)).toEqual([reply]);
  expect(operation?.aborted).toBe(false);
  queue([reply], current.signal);
  owner.abort();
  await vi.runAllTimersAsync();
  expect(operation?.aborted).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);
});

test("failure leaves a future event able to read without an implicit loop", async () => {
  vi.useFakeTimers();
  const signal = new AbortController().signal;
  const read = vi
    .fn<Parameters<typeof queueLiveReactionReads>[0]>()
    .mockResolvedValue(undefined)
    .mockRejectedValueOnce(new Error("network unavailable"));
  const queue = queueLiveReactionReads(read, signal);
  queue([root], signal);
  await vi.runAllTimersAsync();
  expect(read).toHaveBeenCalledTimes(1);
  queue([root], signal);
  await vi.runAllTimersAsync();
  expect(read).toHaveBeenCalledTimes(2);
});

test("an acknowledged action and adjacent events share one account-owned refresh", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const staleVisit = new AbortController();
  const read = vi
    .fn<Parameters<typeof queueLiveReactionReads>[0]>()
    .mockResolvedValue({ reactions: [], observation: "30" });
  const queue = queueLiveReactionReads(read, owner.signal);
  const first = vi.fn();
  const second = vi.fn();
  queue([root], staleVisit.signal);
  queue([root], owner.signal, true, first);
  queue([root], owner.signal, true, second);
  queue([root, reply], staleVisit.signal);
  staleVisit.abort();
  expect(first).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();
  await vi.runAllTimersAsync();
  expect(read).toHaveBeenCalledExactlyOnceWith(
    root,
    expect.objectContaining({ aborted: false }),
    true,
    false,
  );
  expect(first).toHaveBeenCalledExactlyOnceWith(true);
  expect(second).toHaveBeenCalledExactlyOnceWith(true);
});

test("retiring an account settles exact reads that did not dispatch", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const read = vi.fn<Parameters<typeof queueLiveReactionReads>[0]>();
  const queue = queueLiveReactionReads(read, owner.signal);
  const settled = vi.fn();
  queue([root], owner.signal, true, settled);
  owner.abort();
  await vi.runAllTimersAsync();
  expect(settled).toHaveBeenCalledExactlyOnceWith(false);
  expect(read).not.toHaveBeenCalled();
});

test.each(["hidden", "offline"])(
  "does not dispatch a queued exact read after the window becomes %s",
  async (condition) => {
    vi.useFakeTimers();
    const signal = new AbortController().signal;
    const read = vi
      .fn<Parameters<typeof queueLiveReactionReads>[0]>()
      .mockResolvedValue(undefined);
    const queue = queueLiveReactionReads(read, signal);
    queue([root], signal);
    const stopped =
      condition === "hidden"
        ? vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
        : vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await vi.runAllTimersAsync();
    expect(read).not.toHaveBeenCalled();
    stopped.mockRestore();
    queue([root], signal);
    await vi.runAllTimersAsync();
    expect(read).toHaveBeenCalledTimes(1);
  },
);

test("exact read rejection or an overtaking read does not confirm publication", async () => {
  vi.useFakeTimers();
  const signal = new AbortController().signal;
  const read = vi
    .fn<Parameters<typeof queueLiveReactionReads>[0]>()
    .mockRejectedValueOnce(new TypeError("lost GET"))
    .mockResolvedValueOnce(null);
  const queue = queueLiveReactionReads(read, signal);
  const first = vi.fn();
  const next = vi.fn();
  queue([root], signal, true, first);
  await vi.runAllTimersAsync();
  expect(first).toHaveBeenCalledExactlyOnceWith(false);
  queue([root], signal, true, next);
  await vi.runAllTimersAsync();
  expect(next).toHaveBeenCalledExactlyOnceWith(false);
  expect(read).toHaveBeenCalledTimes(2);
});

test.each([true, false])(
  "account dirty work survives a closed conversation (account first: %s)",
  async (first) => {
    vi.useFakeTimers();
    const owner = new AbortController(),
      visit = new AbortController();
    const read = vi
      .fn<Parameters<typeof queueLiveReactionReads>[0]>()
      .mockResolvedValue({ reactions: [] });
    const queue = queueLiveReactionReads(read, owner.signal);
    const account = { done: vi.fn(), failed: vi.fn() };
    const enqueue = () =>
      queue([root], owner.signal, false, undefined, account);
    if (first) enqueue();
    queue([root], visit.signal);
    if (!first) enqueue();
    visit.abort();
    await vi.runAllTimersAsync();
    expect(read).toHaveBeenCalledExactlyOnceWith(
      root,
      expect.any(AbortSignal),
      false,
      true,
    );
    expect(account.done).toHaveBeenCalledExactlyOnceWith(true);
  },
);

test("hidden desktop accounts keep dirty reads, never treat skipped or superseded reads as covered", async () => {
  vi.useFakeTimers();
  const scope = new AbortController().signal;
  const read = vi
    .fn<Parameters<typeof queueLiveReactionReads>[0]>()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce("unavailable");
  const queue = queueLiveReactionReads(read, scope, !isAndroid);
  const account = { done: vi.fn(), failed: vi.fn() };
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  try {
    queue([reply], scope);
    queue([root], scope, false, undefined, account);
    await vi.runAllTimersAsync();
    if (isAndroid) {
      expect(read).not.toHaveBeenCalled();
      expect(account.done).toHaveBeenCalledWith(false);
      return;
    }
    expect(read).toHaveBeenCalledExactlyOnceWith(
      root,
      expect.any(AbortSignal),
      false,
      true,
    );
    expect(account.done).toHaveBeenCalledWith(false);
    queue([root], scope, false, undefined, account);
    await vi.runAllTimersAsync();
    expect(account.done).toHaveBeenLastCalledWith(true);
  } finally {
    visibility.mockRestore();
  }
});
