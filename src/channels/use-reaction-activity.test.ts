import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ReceivedPost } from "./reaction-list.ts";
import { useReactionActivity } from "./use-reaction-activity.ts";
import { root } from "./workspace-thread.test-utils.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function fixture() {
  type Account = Parameters<typeof useReactionActivity>[0];
  const value = {
    membership: "0",
    seenThrough: 1,
    compactTab: "mentions" as const,
    hasNew: true,
  };
  const account = {
    readReactionActivity: vi
      .fn<Account["readReactionActivity"]>()
      .mockResolvedValue(value),
    subscribeToReactionActivity: vi.fn<Account["subscribeToReactionActivity"]>(
      () => vi.fn(),
    ),
    markReactionActivitySeen: vi
      .fn<Account["markReactionActivitySeen"]>()
      .mockResolvedValue({ ...value, seenThrough: 30 }),
    setCompactActivityTab: vi
      .fn<Account["setCompactActivityTab"]>()
      .mockImplementation(async (_team, tab) => ({
        ...value,
        compactTab: tab,
      })),
  };
  const hook = renderHook(
    ({ shown, covered }: { shown?: ReceivedPost[]; covered?: boolean }) =>
      useReactionActivity(account, "team", shown, covered),
    { initialProps: {} as { shown?: ReceivedPost[]; covered?: boolean } },
  );
  return { account, ...hook };
}
const row = (receivedAt: number) => ({
  ...root,
  rootId: null,
  messageSource: null,
  receivedAt,
  membership: "10",
});

test("only leaving a foreground reaction visit marks its rendered maximum, independent of newer activity", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, rerender, result } = fixture();
  await waitFor(() => expect(result.current.ready).toBe(true));
  rerender({ shown: [] });
  rerender({});
  focus.mockReturnValue(false);
  rerender({ shown: [row(10)] });
  rerender({});
  expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
  focus.mockReturnValue(true);
  rerender({ shown: [row(30), row(10)] });
  focus.mockReturnValue(false);
  rerender({ shown: [row(40)] });
  expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
  focus.mockReturnValue(true);
  rerender({});
  expect(account.markReactionActivitySeen).toHaveBeenCalledExactlyOnceWith(
    "team",
    30,
    "10",
  );
  await waitFor(() => expect(result.current.seenThrough).toBe(30));
  expect(result.current.hasNew).toBe(true);
});

test("only the latest compact tab choice is written when the initial membership arrives", async () => {
  const { account, result } = fixture();
  act(() => {
    result.current.select("reactions");
    result.current.select("mentions");
    result.current.select("reactions");
  });
  expect(account.setCompactActivityTab).not.toHaveBeenCalled();
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(account.setCompactActivityTab).toHaveBeenCalledExactlyOnceWith(
    "team",
    "reactions",
    "0",
  );
  expect(result.current.compactTab).toBe("reactions");
});

test.each(["resolve", "reject"])(
  "compact tab writes commit in selection order after a delayed %s",
  async (outcome) => {
    const { account, result } = fixture();
    await waitFor(() => expect(result.current.ready).toBe(true));
    let stored = "mentions";
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    account.setCompactActivityTab.mockImplementation(
      async (_team, tab, membership) => {
        if (tab === "reactions") {
          await blocked;
          if (outcome === "reject") throw new Error("storage");
        }
        stored = tab;
        return { membership, compactTab: tab, seenThrough: 1, hasNew: true };
      },
    );
    await act(async () => {
      result.current.select("reactions");
      result.current.select("mentions");
    });
    const calls = account.setCompactActivityTab.mock.calls.length;
    expect(result.current.compactTab).toBe("mentions");
    await act(async () => release());
    expect(stored).toBe("mentions");
    expect(calls).toBe(1);
    expect(account.setCompactActivityTab).toHaveBeenCalledTimes(2);
    expect(result.current.compactTab).toBe("mentions");
  },
);

test("a delayed activity read cannot reset a later compact tab choice", async () => {
  const { account, result } = fixture();
  await waitFor(() => expect(result.current.ready).toBe(true));
  let pending!: () => void;
  account.readReactionActivity.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        pending = () =>
          resolve({
            membership: "0",
            seenThrough: 1,
            compactTab: "mentions",
            hasNew: true,
          });
      }),
  );
  act(() => account.subscribeToReactionActivity.mock.calls[0][0]());
  await act(async () => result.current.select("reactions"));
  await act(async () => pending());
  expect(result.current.compactTab).toBe("reactions");
  expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
});

test("a drawer hides later reactions without ending the visit", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { account, rerender, result } = fixture();
  await waitFor(() => expect(result.current.ready).toBe(true));
  rerender({ shown: [row(70)] });
  rerender({ shown: [row(80)], covered: true });
  expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
  rerender({});
  expect(account.markReactionActivitySeen).toHaveBeenCalledExactlyOnceWith(
    "team",
    70,
    "10",
  );
});

test("a burst of account publications while the pane is closed needs only one trailing activity read", async () => {
  const { account, result } = fixture();
  await waitFor(() => expect(result.current.ready).toBe(true));
  const read = account.readReactionActivity;
  const before = result.current;
  read.mockClear();
  const notify = account.subscribeToReactionActivity.mock.calls[0][0];
  await act(async () => {
    for (let i = 0; i < 100; i++) notify();
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current).toBe(before);
});
