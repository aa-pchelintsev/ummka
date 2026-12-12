import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { createSavedPostState } from "../mattermost/saved-post-state.ts";
import { openPostCollection } from "./post-collection.ts";
import { openResultTraversal } from "./result-traversal.ts";
import { openSearchResults } from "./search-results-session.ts";

const team = "t".repeat(26),
  channel = "c".repeat(26),
  first = "a".repeat(26),
  second = "b".repeat(26),
  third = "z".repeat(26);
const origin = { rid: 42, teamId: team, channelId: channel, scroll: 90 };
const query = {
  teamId: team,
  terms: "release",
  timeZone: "UTC",
  includeDeletedChannels: false,
  isOrSearch: false,
};

function search() {
  type Account = Parameters<typeof openSearchResults>[0];
  const account = {
    readPostSearchPage: vi.fn<Account["readPostSearchPage"]>(),
    readFileSearchPage: vi.fn<Account["readFileSearchPage"]>(),
  };
  const source = openSearchResults(account, query);
  return { account, source };
}
function posts(ids: string[], isEnd: boolean) {
  return {
    items: ids.map((id) => ({ id, channelId: channel, cards: [] })),
    isEnd,
    firstInaccessiblePostTime: 0,
    matches: null,
  };
}
function gate() {
  let done!: (v: boolean) => void;
  const promise = new Promise<boolean>((resolve) => {
    done = resolve;
  });
  return { done, promise };
}

test("counts only files that can open messages, preserving two distinct file origins for one post", async () => {
  const { account, source } = search();
  const items = [first, third, second].map((id) => ({
    id,
    channelId: channel,
    postId: id === third ? null : first,
  }));
  account.readFileSearchPage.mockResolvedValue({
    items,
    isEnd: false,
    firstInaccessibleFileTime: 0,
  });
  await source.select("files");
  const owner = new AbortController();
  const view = openResultTraversal(
    { kind: "search", tab: "files", model: source },
    origin,
    owner.signal,
  );
  const open = vi.fn<Parameters<typeof view.open>[1]>().mockResolvedValue(true);
  expect(await view.open(first, open)).toBe(true);
  expect(view.getSnapshot()).toEqual({
    rowId: first,
    number: 1,
    count: 2,
    partial: true,
    pending: false,
    canGoBack: false,
    canGoForward: true,
  });
  expect(await view.step(-1, open)).toBe(false);
  expect(await view.step(1, open)).toBe(true);
  expect(await view.step(1, open)).toBe(false);
  expect(open.mock.calls.map(([target]) => target)).toEqual([
    { kind: "file", id: first },
    { kind: "file", id: second },
  ]);
  expect(account.readFileSearchPage).toHaveBeenCalledTimes(1);
  const restore = vi.fn(async () => true);
  expect(await view.takeOrigin(9, restore)).toBeNull();
  expect(restore).not.toHaveBeenCalled();
  expect(await view.takeOrigin(42, restore)).toMatchObject({
    ...origin,
    rowId: second,
    source: { kind: "search", tab: "files" },
  });
  expect(restore).toHaveBeenCalledExactlyOnceWith(
    team,
    channel,
    expect.any(AbortSignal),
  );
  expect(view.getSnapshot()).toBeNull();
  expect(source.getSnapshot().files.items.length).toBe(3);
});

test("commits only confirmed targets, limits concurrent activations and aborts late account responses", async () => {
  const { account, source } = search();
  account.readPostSearchPage.mockResolvedValue(posts([first, second], true));
  await source.select("posts");
  const owner = new AbortController();
  const view = openResultTraversal(
    { kind: "search", tab: "posts", model: source },
    origin,
    owner.signal,
  );
  const ready = vi.fn(async () => true);
  await view.open(first, ready);
  expect(await view.step(1, async () => false)).toBe(false);
  expect(view.getSnapshot()?.rowId).toBe(first);
  const stale = gate();
  let aborted = false;
  const request = view.step(1, async (_target, signal) => {
    signal.addEventListener(
      "abort",
      () => {
        aborted = true;
      },
      { once: true },
    );
    return stale.promise;
  });
  expect(view.getSnapshot()).toMatchObject({
    rowId: first,
    canGoForward: true,
    pending: true,
  });
  expect(await view.step(1, ready)).toBe(false);
  expect(ready).toHaveBeenCalledTimes(1);
  owner.abort();
  expect(aborted).toBe(true);
  stale.done(true);
  expect(await request).toBe(false);
  expect(await view.takeOrigin(origin.rid, async () => true)).toBeNull();
});

test("aborts a pending file whose post association disappears from the live tab", async () => {
  const { account, source } = search();
  const visible = (id: string, postId: string | null = first) => ({
    id,
    channelId: channel,
    postId,
  });
  account.readFileSearchPage
    .mockResolvedValueOnce({
      items: [visible(first), visible(second)],
      isEnd: false,
      firstInaccessibleFileTime: 0,
    })
    .mockResolvedValueOnce({
      items: [visible(second, null)],
      isEnd: true,
      firstInaccessibleFileTime: 0,
    });
  await source.select("files");
  const view = openResultTraversal(
    { kind: "search", tab: "files", model: source },
    origin,
    new AbortController().signal,
  );
  await view.open(first, async () => true);
  const wait = gate();
  const verify = vi.fn<Parameters<typeof view.open>[1]>(
    async () => wait.promise,
  );
  const opening = view.step(1, verify);
  const signal = verify.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);
  await source.more();
  expect(signal?.aborted).toBe(true);
  wait.done(true);
  expect(await opening).toBe(false);
  expect(view.getSnapshot()).toMatchObject({
    rowId: first,
    count: 1,
    partial: false,
    pending: false,
    canGoForward: false,
  });
});

test("retains loaded order during a temporary failure but discards it on denied search results", async () => {
  const { account, source } = search();
  account.readPostSearchPage
    .mockResolvedValueOnce(posts([first, second], false))
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(posts([third], false))
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  await source.select("posts");
  const view = openResultTraversal(
    { kind: "search", tab: "posts", model: source },
    origin,
    new AbortController().signal,
  );
  await view.open(second, async () => true);
  await source.more();
  expect(view.getSnapshot()).toMatchObject({
    number: 2,
    count: 2,
    partial: true,
    canGoForward: false,
  });
  await source.retry();
  expect(view.getSnapshot()).toMatchObject({
    number: 2,
    count: 3,
    canGoForward: true,
  });
  await source.more();
  expect(view.getSnapshot()).toBeNull();
  const open = vi.fn(async () => true);
  expect(await view.step(-1, open)).toBe(false);
  expect(open).not.toHaveBeenCalled();
});

test("changing the search tab invalidates an in-flight first opening", async () => {
  const { account, source } = search();
  account.readPostSearchPage.mockResolvedValue(posts([first], true));
  account.readFileSearchPage.mockResolvedValue({
    items: [],
    isEnd: true,
    firstInaccessibleFileTime: 0,
  });
  await source.select("posts");
  const view = openResultTraversal(
    { kind: "search", tab: "posts", model: source },
    origin,
    new AbortController().signal,
  );
  const wait = gate();
  const late = view.open(first, async () => wait.promise);
  await source.select("files");
  wait.done(true);
  expect(await late).toBe(false);
  expect(view.getSnapshot()).toBeNull();
});

test("retrying a denied search starts over without reopening the old rows", async () => {
  const { account, source } = search();
  account.readPostSearchPage
    .mockResolvedValueOnce(posts([first], false))
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    )
    .mockResolvedValueOnce(posts([second], true));
  await source.select("posts");
  const original = openResultTraversal(
    { kind: "search", tab: "posts", model: source },
    origin,
    new AbortController().signal,
  );
  await original.open(first, async () => true);
  await source.more();
  expect(original.getSnapshot()).toBeNull();
  const loading = source.retry();
  const fresh = openResultTraversal(
    { kind: "search", tab: "posts", model: source },
    origin,
    new AbortController().signal,
  );
  const open = vi.fn(async () => true);
  expect(await fresh.open(first, open)).toBe(false);
  expect(open).not.toHaveBeenCalled();
  await loading;
  expect(await fresh.open(second, open)).toBe(true);
  expect(
    account.readPostSearchPage.mock.calls.map(([query]) => query.page),
  ).toEqual([0, 1, 0]);
});

test("can retry a temporary return error and consumes cancellation from the account", async () => {
  const { account, source } = search();
  account.readPostSearchPage.mockResolvedValue(posts([first, second], true));
  await source.select("posts");
  const owner = new AbortController();
  const view = openResultTraversal(
    { kind: "search", tab: "posts", model: source },
    origin,
    owner.signal,
  );
  await view.open(first, async () => true);
  await expect(
    view.takeOrigin(origin.rid, async () => {
      throw new TypeError("offline");
    }),
  ).rejects.toThrow("offline");
  const returning = view.takeOrigin(
    origin.rid,
    async (_team, _channel, signal) =>
      new Promise<boolean>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  view.cancelPending();
  expect(await returning).toBeNull();
  expect(view.getSnapshot()?.rowId).toBe(first);
  const pending = view.step(
    1,
    async (_target, signal) =>
      new Promise<boolean>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  owner.abort();
  expect(await pending).toBe(false);
});

test.each(["forbidden", "source closed", "account changed"])(
  "does not hand out the original search when the return is %s",
  async (reason) => {
    const { account, source } = search();
    account.readPostSearchPage.mockResolvedValue(posts([first], true));
    await source.select("posts");
    const owner = new AbortController();
    const view = openResultTraversal(
      { kind: "search", tab: "posts", model: source },
      origin,
      owner.signal,
    );
    await view.open(first, async () => true);
    const response = gate();
    const restored = view.takeOrigin(origin.rid, () => response.promise);
    if (reason === "source closed") source.close();
    if (reason === "account changed") owner.abort();
    response.done(reason !== "forbidden");
    expect(await restored).toBeNull();
    expect(view.getSnapshot()).toBeNull();
  },
);

test("uses the same order as collection rows and cancels an opening removed while awaiting its destination", async () => {
  type Account = Parameters<typeof openPostCollection>[0];
  const saved = createSavedPostState();
  const items = [
    { id: first, createAt: 4, channelId: channel, cards: [] },
    { id: second, createAt: 7, channelId: channel, cards: [] },
    { id: third, createAt: 4, channelId: channel, cards: [] },
  ];
  const account = {
    readPinnedChannelPosts: vi.fn<Account["readPinnedChannelPosts"]>(),
    setPostPinned: vi.fn<Account["setPostPinned"]>(),
    setPostSaved: vi.fn<Account["setPostSaved"]>(async (id, value, signal) => {
      signal?.throwIfAborted();
      saved.record(id, value);
    }),
    getSavedPostState: saved.get,
    subscribeToSavedPostWrites: saved.subscribeToWrites,
    readSavedPosts: vi
      .fn<Account["readSavedPosts"]>()
      .mockResolvedValue({ items, firstInaccessiblePostTime: 0 }),
    async readSavedPostPreferences(signal?: AbortSignal) {
      signal?.throwIfAborted();
      const membership = {
        ids: new Set(items.map(({ id }) => id)),
        upperBound: 61,
      };
      saved.publish(saved.beginRead(), membership);
      return membership;
    },
    getSavedPostUpperBound: saved.getUpperBound,
    readSavedPostsAtOffset: vi.fn<Account["readSavedPostsAtOffset"]>(),
  };
  const model = openPostCollection(account, { kind: "all" });
  await model.refresh();
  const view = openResultTraversal(
    { kind: "saved", model },
    origin,
    new AbortController().signal,
  );
  await view.open(second, async () => true);
  expect(view.getSnapshot()).toMatchObject({
    number: 1,
    count: 3,
    partial: true,
  });
  const wait = gate();
  let wanted = "";
  const opening = view.step(1, async (target) => {
    wanted = target.id;
    return wait.promise;
  });
  expect(wanted).toBe(first);
  expect(await model.remove(first)).toBe("removed");
  wait.done(true);
  expect(await opening).toBe(false);
  expect(view.getSnapshot()).toMatchObject({
    rowId: second,
    number: 1,
    count: 2,
    partial: true,
  });
  await view.step(1, async () => true);
  expect(view.getSnapshot()?.rowId).toBe(third);
  await model.remove(third);
  expect(view.getSnapshot()).toBeNull();
});
