import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  type EmojiCatalogAccount,
  openEmojiPaletteResults,
} from "./emoji-palette-results.ts";

type Catalog = Awaited<ReturnType<EmojiCatalogAccount["readCustomEmojiPage"]>>;
function row(index: number, name = `emoji_${index}`) {
  return {
    id: String(index).padStart(26, "0"),
    name,
    creatorId: "u".repeat(26),
    createAt: 1,
    updateAt: 1,
    deleteAt: 0,
  };
}
function response(first: number, count: number): Catalog {
  return {
    kind: "ready",
    emoji: Array.from({ length: count }, (_, i) => row(i + first)),
  };
}
function pending() {
  let resolve!: (answer: Catalog) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Catalog>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function account() {
  return {
    readCustomEmojiPage: vi.fn<EmojiCatalogAccount["readCustomEmojiPage"]>(),
    searchCustomEmoji: vi.fn<EmojiCatalogAccount["searchCustomEmoji"]>(),
  };
}

test("loads every page without scrolling, merges overlaps and stops on an empty page", async () => {
  const api = account();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 200))
    .mockResolvedValueOnce(response(199, 200))
    .mockResolvedValueOnce(response(399, 0));
  const model = openEmojiPaletteResults(api);
  await model.refresh();
  expect(model.getSnapshot().browse.entries).toHaveLength(399);
  expect(model.getSnapshot().browse.entries[200].name).toBe("emoji_200");
  expect(model.getSnapshot().browse.nextPage).toBeNull();
  expect(api.readCustomEmojiPage.mock.calls.map(([query]) => query)).toEqual(
    [0, 1, 2].map((page) => ({ page, perPage: 200 })),
  );
});

test("warms the whole catalog, promotes nearby IDs and continues after closing the picker", async () => {
  const api = account();
  api.readCustomEmojiPage.mockResolvedValue(response(0, 10));
  const gate = pending();
  const lifetime = new AbortController();
  const prefetchEmoji = vi.fn(async (_id: string) => {
    await gate.promise;
  });
  const model = openEmojiPaletteResults({
    ...api,
    lifetime: lifetime.signal,
    imageSources: { prefetchEmoji, peek: () => undefined, acquire: vi.fn() },
  });
  await model.refresh();
  expect(prefetchEmoji).toHaveBeenCalledTimes(4);
  model.prioritize([row(9).id]);
  model.close();
  gate.resolve(response(0, 0));
  await vi.waitFor(() => expect(prefetchEmoji).toHaveBeenCalledTimes(10));
  expect(prefetchEmoji.mock.calls[4][0]).toBe(row(9).id);
  lifetime.abort();
});

test("a signed 429 pauses the queue across close and leaves search available", async () => {
  vi.useFakeTimers();
  try {
    const api = account();
    api.readCustomEmojiPage.mockResolvedValue(response(0, 80));
    api.searchCustomEmoji.mockResolvedValue(response(0, 1));
    const gate = pending();
    let limited = true;
    const prefetchEmoji = vi.fn(async () => {
      if (limited) {
        await gate.promise;
        throw { emoji_retry_after: 30000 };
      }
    });
    const connection = {
      ...api,
      imageSources: { prefetchEmoji, peek: () => undefined, acquire: vi.fn() },
    };
    const model = openEmojiPaletteResults(connection);
    await model.refresh();
    model.close();
    gate.resolve(response(0, 0));
    await vi.advanceTimersByTimeAsync(29999);
    const reopened = openEmojiPaletteResults(connection);
    await reopened.search("emoji");
    expect(reopened.getSnapshot().search.entries).toHaveLength(1);
    expect(prefetchEmoji).toHaveBeenCalledTimes(4);
    limited = false;
    await vi.advanceTimersByTimeAsync(1);
    expect(prefetchEmoji).toHaveBeenCalledTimes(84);
    reopened.close();
  } finally {
    vi.useRealTimers();
  }
});

test("logout stops the remaining background work", async () => {
  const api = account();
  api.readCustomEmojiPage.mockResolvedValue(response(0, 10));
  const gate = pending();
  const lifetime = new AbortController();
  const prefetchEmoji = vi.fn(async () => {
    await gate.promise;
  });
  const model = openEmojiPaletteResults({
    ...api,
    lifetime: lifetime.signal,
    imageSources: { prefetchEmoji, peek: () => undefined, acquire: vi.fn() },
  });
  await model.refresh();
  lifetime.abort();
  gate.resolve(response(0, 0));
  await Promise.all(prefetchEmoji.mock.results.map((call) => call.value));
  await Promise.resolve();
  expect(prefetchEmoji).toHaveBeenCalledTimes(4);
});

test("stops a server repeating a full page and leaves the catalog retryable", async () => {
  const api = account();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 200))
    .mockResolvedValueOnce(response(0, 200))
    .mockResolvedValueOnce(response(200, 2));
  const model = openEmojiPaletteResults(api);
  await model.refresh();
  expect(model.getSnapshot().browse).toMatchObject({
    phase: "failed",
    nextPage: 1,
  });
  await model.retry();
  expect(model.getSnapshot().browse.entries).toHaveLength(202);
});

test("deduplicates reads and retries the failed page while keeping rows", async () => {
  const second = pending();
  const retry = pending();
  const api = account();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 200))
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(retry.promise);
  const model = openEmojiPaletteResults(api);
  const attempt = model.refresh();
  await Promise.resolve();
  const entries = model.getSnapshot().browse.entries;
  await model.refresh();
  expect(api.readCustomEmojiPage).toHaveBeenCalledTimes(2);
  expect(model.getSnapshot().browse).toEqual({
    entries,
    phase: "loading",
    nextPage: 1,
  });
  second.reject(new Error("unreachable"));
  await attempt;
  expect(model.getSnapshot().browse).toEqual({
    entries,
    phase: "failed",
    nextPage: 1,
  });

  const repeating = model.retry();
  await model.retry();
  expect(api.readCustomEmojiPage).toHaveBeenCalledTimes(3);
  expect(api.readCustomEmojiPage.mock.calls[2]?.[0].page).toBe(1);
  retry.resolve(response(200, 1));
  await repeating;
  expect(model.getSnapshot().browse.entries).toHaveLength(201);
  expect(model.getSnapshot().browse.nextPage).toBeNull();
});

test("late pages update browse independently and late cancelled searches cannot replace results", async () => {
  const first = pending();
  const old = pending();
  const recent = pending();
  const api = account();
  api.readCustomEmojiPage.mockReturnValue(first.promise);
  api.searchCustomEmoji
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(recent.promise);
  const model = openEmojiPaletteResults(api);
  const page = model.refresh();
  const previous = model.search("old");
  const latest = model.search("recent");
  expect(api.searchCustomEmoji.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(api.readCustomEmojiPage.mock.calls[0]?.[1]?.aborted).toBe(false);
  first.resolve(response(0, 48));
  await page;
  recent.resolve(response(47, 1));
  await latest;
  old.resolve(response(100, 1));
  await previous;
  expect(model.getSnapshot().search).toMatchObject({
    term: "recent",
    phase: "ready",
    entries: [{ name: "emoji_47" }],
  });
  const browse = model.getSnapshot().browse;
  model.clearSearch();
  expect(model.getSnapshot().search.entries).toEqual([]);
  expect(model.getSnapshot().browse).toBe(browse);
  expect(api.readCustomEmojiPage).toHaveBeenCalledExactlyOnceWith(
    { page: 0, perPage: 200 },
    expect.any(AbortSignal),
  );
});

test("closing the picker cancels only its search, while retiring its account cancels the catalog", async () => {
  const lifetime = new AbortController();
  const old = { ...account(), lifetime: lifetime.signal };
  const next = account();
  const page = pending();
  const search = pending();
  old.readCustomEmojiPage.mockReturnValue(page.promise);
  old.searchCustomEmoji.mockReturnValue(search.promise);
  next.readCustomEmojiPage.mockResolvedValue(response(100, 1));
  const previous = openEmojiPaletteResults(old);
  const changed = vi.fn();
  previous.subscribe(changed);
  const browseRead = previous.refresh();
  const searchRead = previous.search("old");
  previous.close();
  changed.mockClear();

  expect(old.readCustomEmojiPage.mock.calls[0]?.[1]?.aborted).toBe(false);
  expect(old.searchCustomEmoji.mock.calls[0]?.[1]?.aborted).toBe(true);
  lifetime.abort();

  const replacement = openEmojiPaletteResults(next);
  await replacement.refresh();
  expect(old.readCustomEmojiPage.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(old.searchCustomEmoji.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(next.readCustomEmojiPage.mock.calls[0]?.[0].page).toBe(0);
  page.resolve(response(0, 200));
  search.resolve(response(0, 1));
  await Promise.all([browseRead, searchRead]);
  expect(changed).not.toHaveBeenCalled();
  expect(previous.getSnapshot().browse.entries).toEqual([]);
  expect(previous.getSnapshot().search.entries).toEqual([]);
  expect(replacement.getSnapshot().browse.entries).toMatchObject([
    { name: "emoji_100" },
  ]);
});

test("an offset shift keeps the omitted live ID until signed confirmation", async () => {
  const api = account();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 200))
    .mockResolvedValueOnce(response(200, 1))
    .mockResolvedValueOnce(response(0, 200))
    .mockResolvedValueOnce(response(201, 0));
  const confirmMissingEmoji = vi.fn().mockResolvedValue(false);
  const model = openEmojiPaletteResults({
    ...api,
    imageSources: {
      peek: () => undefined,
      acquire: vi.fn(),
      confirmMissingEmoji,
    },
  });
  await model.refresh();
  await model.refresh();
  expect(confirmMissingEmoji).toHaveBeenCalledExactlyOnceWith(row(200).id);
  expect(model.getSnapshot().browse.entries.at(-1)?.name).toBe("emoji_200");
  expect(model.getSnapshot().browse.missing).toBeUndefined();
});

test("reopens with confirmed pages, shares the held refresh and retains the same order", async () => {
  const api = account();
  const refresh = pending();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 200))
    .mockResolvedValueOnce(response(200, 2))
    .mockReturnValueOnce(refresh.promise)
    .mockResolvedValueOnce(response(202, 1));
  const signed = {
    ...api,
    imageSources: {
      peek: () => undefined,
      acquire: vi.fn(),
      confirmMissingEmoji: vi.fn().mockResolvedValue(true),
    },
  };
  const original = openEmojiPaletteResults(signed);
  await original.refresh();

  const confirmed = original.getSnapshot().browse;
  original.close();

  const second = openEmojiPaletteResults(signed);
  expect(second.getSnapshot().browse).toBe(confirmed);
  const started = second.refresh();
  expect(second.getSnapshot().browse.entries).toBe(confirmed.entries);
  second.close();
  const third = openEmojiPaletteResults(signed);
  await third.refresh();
  expect(third.getSnapshot().browse.entries).toBe(confirmed.entries);
  expect(
    api.readCustomEmojiPage.mock.calls.map(([query]) => query.page),
  ).toEqual([0, 1, 0]);

  refresh.resolve(response(0, 200));
  await started;
  expect(third.getSnapshot().browse.entries).toHaveLength(201);
  expect(third.getSnapshot().browse.entries.at(-1)?.name).toBe("emoji_202");
});

test("retains results on a transient failure, then retires them and an in-flight search on refusal", async () => {
  const failingRefresh = pending();
  const retry = pending();
  const lateSearch = pending();
  const api = account();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 2))
    .mockReturnValueOnce(failingRefresh.promise)
    .mockReturnValueOnce(retry.promise);
  api.searchCustomEmoji
    .mockResolvedValueOnce(response(1, 1))
    .mockReturnValueOnce(lateSearch.promise);
  const first = openEmojiPaletteResults(api);
  await first.refresh();
  await first.search("emoji_1");
  first.close();

  const reopened = openEmojiPaletteResults(api);
  const refresh = reopened.refresh();
  const search = reopened.search("emoji_1");
  expect(reopened.getSnapshot().search).toMatchObject({
    term: "emoji_1",
    phase: "loading",
    entries: [{ name: "emoji_1" }],
  });
  failingRefresh.reject(new TypeError("lost response"));
  await refresh;
  expect(reopened.getSnapshot().browse).toMatchObject({
    phase: "failed",
    entries: [{ name: "emoji_0" }, { name: "emoji_1" }],
  });
  const repeating = reopened.retry();
  retry.reject(new ResponseError(new Response(null, { status: 403 })));
  await repeating;
  lateSearch.resolve(response(1, 1));
  await search;
  expect(reopened.getSnapshot()).toEqual({
    browse: { phase: "disabled", entries: [], nextPage: null },
    search: { phase: "idle", entries: [], term: "" },
    denied: true,
  });
  expect(
    api.readCustomEmojiPage.mock.calls.map(([query]) => query.page),
  ).toEqual([0, 0, 0]);
  const other = openEmojiPaletteResults(account());
  expect(other.getSnapshot().browse.entries).toEqual([]);
  expect(other.getSnapshot().denied).toBe(false);
});

test("a visible tile can retire an ID returned by the catalog before deletion", async () => {
  const api = account();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 2))
    .mockRejectedValue(new Error("offline"));
  let missing!: (id: string) => void;
  const connection = {
    ...api,
    imageSources: {
      onMissingEmoji(listener: (id: string) => void) {
        missing = listener;
      },
      peek: () => undefined,
      acquire: vi.fn(),
    },
  };
  const picker = openEmojiPaletteResults(connection);
  await picker.refresh();
  expect(picker.getSnapshot().browse.entries).toHaveLength(2);
  missing(row(0).id);
  expect(picker.getSnapshot().browse.entries.map((entry) => entry.id)).toEqual([
    row(1).id,
  ]);
  picker.close();
  const next = openEmojiPaletteResults(connection);
  await next.refresh();
  expect(next.getSnapshot().browse.phase).toBe("failed");
  expect(next.getSnapshot().browse.missing?.has(row(0).id)).toBe(true);
  next.close();
});

test("a missing Recent ID survives disabled access until a newer page lists it again", async () => {
  const api = account();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 1))
    .mockResolvedValueOnce({ kind: "disabled" })
    .mockResolvedValueOnce(response(0, 0))
    .mockResolvedValueOnce(response(0, 1));
  let missing!: (id: string) => void;
  const restoreListedEmoji = vi.fn().mockResolvedValue(undefined);
  const confirmMissingEmoji = vi.fn(() => new Promise<boolean>(() => {}));
  const sources = {
    onMissingEmoji(listener: (id: string) => void) {
      missing = listener;
    },
    restoreListedEmoji,
    confirmMissingEmoji,
    peek: () => undefined,
    acquire: vi.fn(),
  };
  const model = openEmojiPaletteResults({ ...api, imageSources: sources });
  await model.refresh();
  missing(row(0).id);
  await model.refresh();
  expect(model.getSnapshot().denied).toBe(true);
  await model.refresh();
  model.checkOmissions([row(0).id]);
  expect(model.getSnapshot().browse.missing?.has(row(0).id)).toBe(true);
  expect(confirmMissingEmoji).not.toHaveBeenCalled();
  await model.refresh();
  expect(restoreListedEmoji.mock.calls).toEqual([[[row(0).id]], [[row(0).id]]]);
  expect(model.getSnapshot().browse.entries[0].id).toBe(row(0).id);
  expect(model.getSnapshot().browse.missing?.has(row(0).id)).toBe(false);
  model.close();
});

test("the first signed page after reconnect restores a persisted replica miss before warming", async () => {
  const api = account();
  api.readCustomEmojiPage.mockResolvedValue(response(0, 2));
  const order: string[] = [];
  const model = openEmojiPaletteResults({
    ...api,
    imageSources: {
      peek: () => undefined,
      acquire: vi.fn(),
      async restoreListedEmoji(ids) {
        expect(ids).toEqual([row(0).id, row(1).id]);
        order.push("listed");
      },
      async prefetchEmoji(id) {
        order.push(id);
      },
    },
  });
  await model.refresh();
  expect(order).toEqual(["listed", row(0).id, row(1).id]);
  model.close();
});
