import { onBackButtonPress } from "@tauri-apps/api/app";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import "../empty-link-inbox.test-utils.ts";
import { design, fixture, root } from "./navigation-app.test-utils.tsx";

vi.mock("../appearance/android-system-bars.ts", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../appearance/android-system-bars.ts")
  >()),
  syncAndroidSystemBars: vi.fn(),
}));
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));
vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("../mattermost/native-rest.ts", () => ({
  openAccountRestConnection: vi.fn(),
}));

const post = {
  ...root,
  cardRevision: { updateAt: root.updateAt, dispatch: 1 },
  cards: [
    {
      fields: [],
      actions: [
        {
          id: "stage",
          name: "Stage",
          kind: "options" as const,
          disabled: false,
          options: [{ text: "Live", value: "live" }],
        },
      ],
    },
  ],
};

test("the wide workspace owns Back for a channel card selector without a thread", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const listen = vi.mocked(onBackButtonPress);
  listen.mockClear();
  const { account } = fixture({});
  const executeCardAction = vi.fn();
  Object.assign(account, { executeCardAction });
  account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
    posts: [
      {
        ...post,
        channelId,
        message: "Daily",
      },
    ],
    older: { kind: "end" },
    newer: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  const trigger = await screen.findByRole("button", { name: "Stage" });
  expect(listen).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  expect(screen.getByRole("listbox")).toBe(document.activeElement);
  if (process.env.TAURI_ENV_PLATFORM === "android") {
    expect(listen).toHaveBeenCalledOnce();
    const [press] = listen.mock.calls[0];
    const subscription = await listen.mock.results[0].value;
    await act(() => press({ canGoBack: false }));
    await waitFor(() => expect(subscription.unregister).toHaveBeenCalledOnce());
  } else {
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  }
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("button", { name: "Stage" })).toBe(
    document.activeElement,
  );
  expect(executeCardAction).not.toHaveBeenCalled();
});

test("Back cancels an open directory in the workspace before its first page arrives", async () => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 700);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
  const listen = vi.mocked(onBackButtonPress);
  listen.mockClear();
  const { account } = fixture({});
  const executeCardAction = vi.fn();
  const readCardDirectory = vi.fn().mockReturnValue(new Promise(() => {}));
  Object.assign(account, { executeCardAction, readCardDirectory });
  account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
    posts: [
      {
        ...post,
        channelId,
        message: "Daily",
        cards: [
          {
            fields: [],
            actions: [
              {
                kind: "users" as const,
                id: "assign",
                name: "Assign",
                disabled: false,
              },
            ],
          },
        ],
      },
    ],
    older: { kind: "end" },
    newer: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  const trigger = await screen.findByRole("button", { name: "Assign" });
  fireEvent.click(trigger);
  await screen.findByRole("combobox", { name: "Name or @username" });
  expect(readCardDirectory).toHaveBeenCalledOnce();
  const [, signal] = readCardDirectory.mock.calls[0];
  if (process.env.TAURI_ENV_PLATFORM === "android")
    expect(
      screen.getByRole("listbox").closest("dialog")?.dataset.presentation,
    ).toBe("screen");
  if (process.env.TAURI_ENV_PLATFORM === "android") {
    const [press] = listen.mock.calls.at(-1) ?? [];
    if (!press) throw new Error("Missing Back listener");
    await act(async () => press({ canGoBack: false }));
  } else fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  await waitFor(() => expect(signal.aborted).toBe(true));
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(executeCardAction).not.toHaveBeenCalled();
});

test("an edit committed during the initial quote lookup blocks the first stale menu", async () => {
  const { account } = fixture({});
  const executeCardAction = vi.fn();
  const prepareOpeningPosts = vi.fn(
    async ([{ channelId }]: { channelId: string }[]) => {
      if (prepareOpeningPosts.mock.calls.length === 1)
        account.notifyChannelHistoryChanged(channelId, undefined, [
          {
            ...post,
            channelId,
            kind: "save",
            cardRevision: { updateAt: root.updateAt, dispatch: 2 },
            cards: [
              {
                fields: [],
                actions: [
                  {
                    ...post.cards[0].actions[0],
                    options: [{ text: "Test", value: "test" }],
                  },
                ],
              },
            ],
          },
        ]);
      return [{ ...post, channelId }];
    },
  );
  Object.assign(account, { executeCardAction, prepareOpeningPosts });
  account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
    posts: [
      {
        ...post,
        channelId,
        cards: [
          ...post.cards,
          {
            fields: [],
            linkPreview: {
              kind: "permalink",
              postId: "p".repeat(26),
              channelId,
              channelName: "General",
              channelType: "O",
              team: "team",
            },
          },
        ],
      },
    ],
    older: { kind: "end" },
    newer: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  const trigger = await screen.findByRole("button", { name: "Stage" });
  expect(prepareOpeningPosts).toHaveBeenCalled();
  fireEvent.click(trigger);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(trigger.getAttribute("aria-disabled")).toBe("true");
  expect(executeCardAction).not.toHaveBeenCalled();
});

test.skipIf(process.env.TAURI_ENV_PLATFORM !== "android")(
  "a newer menu keeps its channel while an older sidebar write finishes",
  async () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(
      function (this: Element) {
        return this.classList.contains("timeline-scroll") ? 600 : 0;
      },
    );
    const { account } = fixture({});
    const executeCardAction = vi.fn();
    Object.assign(account, { executeCardAction });
    account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
      posts: [
        channelId === design
          ? { ...root, id: "e".repeat(26), message: "Design post" }
          : { ...post, channelId, message: "Home post" },
      ],
      older: { kind: "end" },
      newer: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));
    await screen.findByText("Home post");
    for (const [name, message] of [
      ["Design", "Design post"],
      ["Home", "Home post"],
    ]) {
      fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
      fireEvent.click(screen.getByRole("button", { name }));
      await screen.findByText(message);
    }
    fireEvent.keyDown(document, { code: "KeyK", key: "k", ctrlKey: true });
    const picker = within(
      await screen.findByRole("dialog", { name: "Find a channel" }),
    );
    fireEvent.change(picker.getByRole("combobox"), {
      target: { value: "Design" },
    });
    const select = account.selectSidebarChannel.getMockImplementation();
    if (!select) throw Error("Missing selection write");
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    account.selectSidebarChannel
      .mockClear()
      .mockImplementationOnce(async (...args) => {
        await pending;
        return select(...args);
      });
    fireEvent.click(await picker.findByRole("option", { name: /Design/ }));
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledOnce(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Stage" }));
    const list = screen.getByRole("listbox");
    expect(document.activeElement).toBe(list);
    await act(async () => finish());
    expect(list.isConnected).toBe(true);
    expect(document.activeElement).toBe(list);
    expect(screen.getByText("Home post")).toBeTruthy();
    expect(executeCardAction).not.toHaveBeenCalled();
  },
);
