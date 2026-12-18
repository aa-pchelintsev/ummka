import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { openReactionList, reactionAuthors } from "./reaction-list.ts";
import { root } from "./workspace-thread.test-utils.ts";

const item = (id: string, at: number, channelId = "room") => ({
  at,
  post: { ...root, id, channelId, rootId: null, messageSource: null },
});
const page = (items: ReturnType<typeof item>[], more = false) => ({
  membership: "0",
  items,
  next: more
    ? { at: items.at(-1)?.at ?? 0, id: items.at(-1)?.post.id ?? "" }
    : null,
});
function fixture() {
  type Account = Parameters<typeof openReactionList>[0];
  const account = {
    readReceivedReactions: vi
      .fn<Account["readReceivedReactions"]>()
      .mockResolvedValue(page([])),
    refreshReceivedReactions: vi
      .fn<Account["refreshReceivedReactions"]>()
      .mockResolvedValue("updated"),
    subscribeToReactionActivity: vi.fn<Account["subscribeToReactionActivity"]>(
      () => vi.fn(),
    ),
  };
  const model = openReactionList(account, "team");
  const notify = () =>
    account.subscribeToReactionActivity.mock.calls.at(-1)?.[0]();
  return {
    account,
    model,
    notify,
    order: () => model.getSnapshot().items.map((post) => post.id),
  };
}

test("appends older pages, keeps the open order during changes and restores latest order on a fresh visit", async () => {
  const { account, model, notify, order } = fixture();
  const read = account.readReceivedReactions;
  const first = page([item("a", 30), item("b", 20)], true);
  read
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(page([item("c", 10)]));
  await model.revalidate(false);
  expect(account.refreshReceivedReactions).not.toHaveBeenCalled();
  await model.load();
  expect(read).toHaveBeenLastCalledWith("team", first.next);
  expect(order()).toEqual(["a", "b", "c"]);
  read
    .mockResolvedValueOnce(page([item("c", 40), item("a", 30)], true))
    .mockResolvedValueOnce(page([item("b", 20)]));
  notify();
  await vi.waitFor(() =>
    expect(model.getSnapshot().items.at(-1)?.receivedAt).toBe(40),
  );
  expect(order()).toEqual(["a", "b", "c"]);
  model.suspend();
  read
    .mockResolvedValueOnce(page([item("c", 40), item("a", 30)], true))
    .mockResolvedValueOnce(page([item("b", 20)]));
  const opening = model.beginVisit(false, ["b"]);
  expect(order()).toEqual([]);
  await opening;
  expect(order()).toEqual(["c", "a", "b"]);
  model.close();
});

test("a denied channel disappears even if a pending page still includes it", async () => {
  const { account, model, order } = fixture();
  const read = account.readReceivedReactions;
  read
    .mockResolvedValueOnce(page([item("a", 30), item("b", 20, "other")], true))
    .mockResolvedValueOnce(page([item("c", 10)]));
  await model.revalidate(false);
  const pending = model.load();
  model.setChannelDenied("room", true);
  await pending;
  expect(order()).toEqual(["b"]);
  read.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  await model.revalidate(false);
  expect(order()).toEqual([]);
  expect(model.getSnapshot().status).toBe("forbidden");
});

test("the list keeps a local result on search failure and ignores a retired search", async () => {
  const { model, account, order } = fixture();
  account.readReceivedReactions.mockResolvedValue(page([item("a", 1)]));
  account.refreshReceivedReactions.mockRejectedValueOnce(new Error("network"));
  await model.revalidate(true);
  expect(model.getSnapshot().status).toBe("network");
  expect(order()).toEqual(["a"]);
  let resolve!: () => void;
  account.refreshReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = () => done("updated");
      }),
  );
  const pending = model.revalidate(true);
  await vi.waitFor(() =>
    expect(account.refreshReceivedReactions).toHaveBeenCalledTimes(2),
  );
  model.suspend();
  account.readReceivedReactions.mockResolvedValue(page([]));
  resolve();
  await pending;
  expect(order()).toEqual(["a"]);
  await model.revalidate(true);
  expect(order()).toEqual([]);
  expect(model.getSnapshot().status).toBe("ready");
});

test("one author contributes at most one name ordered by newest active reaction then id", () => {
  const { post } = item("a", 1);
  const row = (userId: string, updateAt: number) => ({
    postId: post.id,
    channelId: post.channelId,
    createAt: 1,
    updateAt,
    deleteAt: 0,
    emojiName: "wave",
    userId,
    remoteId: "",
  });
  expect(
    reactionAuthors({
      ...post,
      receivedAt: 4,
      membership: "0",
      reactions: [
        row("b", 1),
        row("a", 3),
        row("c", 3),
        { ...row("b", 4), emojiName: "star" },
      ],
    }),
  ).toEqual(["b", "a", "c"]);
});

test.each([true, false])(
  "a newer offline publication settles the initial load (empty %s)",
  async (empty) => {
    const { model, account, notify, order } = fixture();
    const read = account.readReceivedReactions;
    let first!: () => void, latest!: () => void;
    read
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            first = () => resolve(page([item("old", 1)]));
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            latest = () => resolve(page(empty ? [] : [item("new", 3)]));
          }),
      );
    const initial = model.revalidate(false);
    notify();
    first();
    await initial;
    latest();
    await vi.waitFor(() => expect(model.getSnapshot().status).toBe("ready"));
    expect(order()).toEqual(empty ? [] : ["new"]);
    model.close();
  },
);

test("a burst of 100 reaction notifications while open needs only a single trailing read", async () => {
  const { model, account, notify, order } = fixture();
  await model.revalidate(false);
  const read = account.readReceivedReactions.mockClear();
  read
    .mockResolvedValueOnce(page([item("first", 1)]))
    .mockResolvedValue(page([item("last", 2)]));
  for (let i = 0; i < 100; i++) notify();
  expect(read).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(order()).toEqual(["last"]));
  expect(read).toHaveBeenCalledTimes(2);
  model.close();
});

test("reaction paging progresses while publications arrive during every rebuild", async () => {
  const { model, account, notify, order } = fixture();
  const read = account.readReceivedReactions;
  const first = page([item("one", 3)], true),
    second = page([item("two", 2)], true);
  read.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  await model.revalidate(false);
  await model.load();
  read.mockClear();
  let publications = 10;
  read.mockImplementation(async (_team, cursor) => {
    if (publications-- > 0) queueMicrotask(notify);
    if (!cursor) return first;
    return cursor.id === "one" ? second : page([item("three", 1)]);
  });
  notify();
  await model.load();
  expect(read.mock.calls.slice(0, 3).map(([, cursor]) => cursor?.id)).toEqual([
    undefined,
    "one",
    "two",
  ]);
  expect(order()).toEqual(["one", "two", "three"]);
  model.close();
});

test("live reactions replace first load with a warm refresh while the server is pending", async () => {
  const { account, model, notify } = fixture();
  let finish!: () => void;
  account.refreshReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve("updated");
      }),
  );
  const pending = model.revalidate(true);
  await vi.waitFor(() => expect(finish).toBeDefined());
  expect(model.getSnapshot().status).toBe("loading");
  account.readReceivedReactions.mockResolvedValue(page([item("live", 30)]));
  notify();
  await vi.waitFor(() => expect(model.getSnapshot().items).toHaveLength(1));
  expect(model.getSnapshot().status).toBe("refreshing");
  finish();
  await pending;
  expect(model.getSnapshot().status).toBe("ready");
  model.close();
});

test("reaction reading can move during the lookup of displaced rows", async () => {
  const { account, model, notify, order } = fixture();
  const read = account.readReceivedReactions;
  const first = Array.from({ length: 30 }, (_, i) => item(String(i), 100 - i));
  read.mockResolvedValueOnce(page(first, true));
  await model.revalidate(false);
  let focused = "28";
  model.trackReading(() => [focused]);
  let finish!: () => void;
  read
    .mockResolvedValueOnce(
      page([item("a", 120), item("b", 110), ...first.slice(0, -2)], true),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(page([first[28]]));
        }),
    )
    .mockResolvedValueOnce(page([first[29]]));
  notify();
  await vi.waitFor(() => expect(finish).toBeDefined());
  expect(read).toHaveBeenLastCalledWith("team", null, 30, ["28"]);
  focused = "29";
  finish();
  await vi.waitFor(() => expect(order()).toContain("a"));
  expect(read).toHaveBeenLastCalledWith("team", null, 30, ["29"]);
  expect(order()).toContain("29");
  model.close();
});

test("reaction paging resumes at the replacement cursor after membership changes", async () => {
  const { model, account, order } = fixture();
  const read = account.readReceivedReactions;
  const replacement = { ...page([item("new", 40)], true), membership: "2" };
  read
    .mockResolvedValueOnce(page([item("old", 20)], true))
    .mockResolvedValueOnce({ ...page([]), membership: "2" })
    .mockResolvedValueOnce(replacement)
    .mockResolvedValueOnce({ ...page([item("older", 30)]), membership: "2" });
  await model.revalidate(false);
  await model.load();
  expect(order()).toEqual(["new"]);
  expect(model.getSnapshot()).toMatchObject({
    status: "ready",
    edge: "idle",
    next: replacement.next,
  });
  await model.load();
  expect(read).toHaveBeenLastCalledWith("team", replacement.next);
  expect(order()).toEqual(["new", "older"]);
  model.close();
});

test("queued reaction paging waits for the server commit even during a prior publication", async () => {
  const { model, account, notify, order } = fixture();
  const read = account.readReceivedReactions;
  const cached = page([item("a", 30), item("b", 20)], true);
  const updated = page([item("new", 40), item("a", 30)], true);
  let finish!: () => void, release!: () => void;
  account.refreshReceivedReactions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve("updated");
      }),
  );
  read
    .mockResolvedValueOnce(cached)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(cached);
        }),
    )
    .mockResolvedValueOnce(updated)
    .mockResolvedValueOnce(page([item("b", 20), item("c", 10)]));
  const pending = model.revalidate(true);
  await vi.waitFor(() => expect(finish).toBeDefined());
  notify();
  const load = model.load();
  finish();
  await Promise.resolve();
  release();
  await Promise.all([pending, load]);
  expect(read.mock.calls.map(([, cursor]) => cursor)).toEqual([
    null,
    null,
    null,
    updated.next,
  ]);
  expect(order()).toEqual(["new", "a", "b", "c"]);
  model.close();
});

test("paging waits for the refreshed cursor and retains newly discovered rows", async () => {
  const { model, account, order } = fixture();
  const read = account.readReceivedReactions;
  const fresh = page([item("new", 40), item("a", 30)], true);
  let complete!: () => void;
  read
    .mockResolvedValueOnce(page([item("a", 30), item("b", 20)], true))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = () => resolve(fresh);
        }),
    )
    .mockResolvedValueOnce(page([item("b", 20)]));
  const pending = model.revalidate(true);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  const loading = model.load();
  expect(read).toHaveBeenCalledTimes(2);
  complete();
  await Promise.all([pending, loading]);
  expect(read).toHaveBeenLastCalledWith("team", fresh.next);
  expect(order()).toEqual(["new", "a", "b"]);
  model.close();
});

test.each(["traversal", "reading"])(
  "%s rechecks only displaced rows, retaining eligible replies beyond the current cursor",
  async (mode) => {
    const { account, model, notify, order } = fixture();
    const read = account.readReceivedReactions;
    const first = Array.from({ length: 30 }, (_, i) =>
      item(String(i), 100 - i),
    );
    read.mockResolvedValueOnce(page(first, true));
    await model.revalidate(false);
    if (mode === "traversal") model.retainTraversal(order());
    else model.trackReading(() => ["28", "29"]);
    const newHead = page([item("new", 110), ...first.slice(0, -1)], true);
    read
      .mockResolvedValueOnce(newHead)
      .mockResolvedValueOnce(page([first[29]]));
    notify();
    await vi.waitFor(() => expect(order()).toHaveLength(31));
    expect(read).toHaveBeenLastCalledWith("team", null, 30, ["29"]);
    expect(order().at(-1)).toBe("29");
    expect(model.getSnapshot().next).toEqual(newHead.next);
    read.mockResolvedValueOnce(newHead).mockResolvedValueOnce(page([]));
    notify();
    await vi.waitFor(() => expect(order()).not.toContain("29"));
    model.close();
  },
);
