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
    ({ shown }: { shown?: ReceivedPost[] }) =>
      useReactionActivity(account, "team", shown),
    { initialProps: {} as { shown?: ReceivedPost[] } },
  );
  return { account, ...hook };
}
const row = (receivedAt: number) => ({
  ...root,
  rootId: null,
  messageSource: null,
  receivedAt,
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
  );
  await waitFor(() => expect(result.current.seenThrough).toBe(30));
  expect(result.current.hasNew).toBe(true);
});

test("a delayed activity read cannot reset a later compact tab choice", async () => {
  const { account, result } = fixture();
  await waitFor(() => expect(result.current.ready).toBe(true));
  let pending!: () => void;
  account.readReactionActivity.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        pending = () =>
          resolve({ seenThrough: 1, compactTab: "mentions", hasNew: true });
      }),
  );
  act(() => account.subscribeToReactionActivity.mock.calls[0][0]());
  await act(async () => result.current.select("reactions"));
  await act(async () => pending());
  expect(result.current.compactTab).toBe("reactions");
  expect(account.markReactionActivitySeen).not.toHaveBeenCalled();
});
