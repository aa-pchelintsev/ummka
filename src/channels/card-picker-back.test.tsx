import { onBackButtonPress } from "@tauri-apps/api/app";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import "../empty-link-inbox.test-utils.ts";
import { fixture, root } from "./navigation-app.test-utils.tsx";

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
