import { readFileSync } from "node:fs";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { createChannelHistoryChanges } from "../mattermost/channel-history-changes.ts";
import {
  type LocalPost,
  localHistoryWindowLimit,
} from "../mattermost/local-history.ts";
import { takePersonalActions } from "../mattermost/personal-card-actions.ts";
import { ChannelTimeline } from "./ChannelTimeline.tsx";
import { cardCommandsFor } from "./card-commands.ts";
import { PrivateMessages, privateMessages } from "./PrivateSystemMessages.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { PostActionScope, usePostActionScope } from "./post-action-scope.ts";
import {
  capturePublishedReadingOrigin,
  publishedOriginLink,
} from "./published-reading-history.ts";
import "./workspace-dom.test-utils.ts";

afterEach(cleanup);
const button = {
  kind: "button" as const,
  id: "5421",
  name: "Anna",
  disabled: false,
};
const bot: LocalPost = {
  channelId: "c".repeat(26),
  id: "p".repeat(26),
  rootId: null,
  userId: "u".repeat(26),
  createAt: 41,
  updateAt: 41,
  editAt: 0,
  type: "",
  message: "Daily",
  messageSource: null,
  hashtags: "",
  isPinned: false,
  cards: [
    {
      fields: [],
      actions: [
        button,
        {
          ...button,
          id: "later",
          name: "Later",
          disabled: true,
          tooltip: "Expired",
        },
      ],
    },
  ],
};

function setup() {
  const owner = new AbortController();
  const changes = createChannelHistoryChanges();
  const account = {
    subscribeToChannelHistory: changes.subscribe,
    readSavedPost: vi.fn().mockResolvedValue(bot),
    lifetime: owner.signal,
    readCardDirectory: vi.fn(),
    executeCardAction: vi.fn().mockResolvedValue({ kind: "accepted" }),
    readPermalinkPost: vi.fn().mockResolvedValue(bot),
    getSavedPostState: vi.fn(),
    getSavedPostPresentation: vi.fn(),
    isSavedPostPending: vi.fn(),
    subscribeToSavedPostState: () => () => {},
    setPostSaved: vi.fn(),
  };
  const issue = vi.fn();
  const commands = cardCommandsFor(account, issue);
  return { account, commands, issue, owner, changes };
}
function Timeline({
  fixture: { account, commands, issue },
  post = bot,
  teamId = "t".repeat(26),
  online = true,
}: {
  fixture: ReturnType<typeof setup>;
  post?: LocalPost;
  teamId?: string;
  online?: boolean;
}) {
  const scope = usePostActionScope(
    "timeline",
    "https://chat.example.test",
    "team",
    "me",
    "en",
    false,
    account,
    online,
    issue,
    vi.fn(),
  );
  return (
    <PostActionScope
      value={{
        ...scope,
        cardCommands: commands,
        cardDirectory: {
          account,
          teamId,
          format: "full_name",
          sessionIssue: issue,
        },
      }}
    >
      <ChannelTimeline
        channelId={post.channelId}
        locale="en"
        offline={!online}
        author={() => ({ name: "Bot" })}
        page={{
          posts: [post],
          older: { kind: "end" },
          newer: { kind: "end" },
          firstInaccessiblePostTime: 0,
        }}
      />
    </PostActionScope>
  );
}

test("a button-only attachment locks both views and only a new post removes a button", async () => {
  const fixture = setup();
  const { account } = fixture;
  let finish!: () => void;
  account.executeCardAction.mockReturnValue(
    new Promise((resolve) => {
      finish = () => resolve({ kind: "accepted" });
    }),
  );
  const view = render(
    <>
      <Timeline fixture={fixture} />
      <Timeline fixture={fixture} />
    </>,
  );
  const [first, other] = screen.getAllByRole("button", { name: "Anna" });
  const later = screen.getAllByRole("button", { name: "Later" })[0];
  expect(later.dataset.tooltip).toBe("Expired");
  expect(later.hasAttribute("data-tooltip-tap")).toBe(true);
  expect(first.hasAttribute("data-tooltip-tap")).toBe(false);
  expect(
    screen.getAllByRole("button", { name: "Later", description: "Expired" }),
  ).toHaveLength(2);
  fireEvent.click(later);
  expect(account.executeCardAction).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(first, { key: "Enter", repeat: true })).toBe(false);
  fireEvent.click(first);
  expect(other.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(other);
  expect(account.executeCardAction.mock.calls).toEqual([[bot.id, button.id]]);
  await act(async () => finish());
  expect(account.readPermalinkPost).toHaveBeenCalledOnce();
  expect(screen.getAllByText("The bot accepted the command.")).toHaveLength(2);
  expect(document.activeElement).toBe(first);
  const updated = {
    ...bot,
    updateAt: 42,
    cards: [{ fields: [], text: "✓ Anna" }],
  };
  view.rerender(
    <>
      <Timeline fixture={fixture} post={updated} />
      <Timeline fixture={fixture} post={updated} />
    </>,
  );
  expect(screen.queryByRole("button", { name: "Anna" })).toBeNull();
  expect(document.activeElement?.getAttribute("data-post-id")).toBe(bot.id);
  expect(screen.queryByText("The bot accepted the command.")).toBeNull();
});

test("a failed check only retries the read, never the command", async () => {
  const fixture = setup();
  const { account } = fixture;
  account.executeCardAction.mockResolvedValue({ kind: "unconfirmed" });
  account.readPermalinkPost.mockRejectedValueOnce(new Error("network"));
  render(<Timeline fixture={fixture} />);
  const anna = screen.getByRole("button", { name: "Anna" });
  fireEvent.click(anna);
  const check = await screen.findByText("Check card");
  fireEvent.click(anna);
  check.focus();
  fireEvent.click(check);
  expect(check.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(check);
  expect(anna.hasAttribute("aria-busy")).toBe(false);
  fireEvent.click(check);
  await screen.findByText(/The card is unchanged/);
  expect(account.executeCardAction).toHaveBeenCalledOnce();
  expect(account.readPermalinkPost).toHaveBeenCalledTimes(2);
  expect(anna.getAttribute("aria-disabled")).toBe("false");
});

test("offline actions are never queued, refusal and session expiry remain distinct", async () => {
  const fixture = setup();
  const { account, issue } = fixture;
  const view = render(<Timeline fixture={fixture} online={false} />);
  const press = () =>
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  press();
  await screen.findByText(/Offline. The command/);
  view.rerender(<Timeline fixture={fixture} />);
  expect(account.executeCardAction).not.toHaveBeenCalled();
  account.executeCardAction.mockResolvedValueOnce({ kind: "unavailable" });
  press();
  await screen.findByText(/no longer available/);
  account.executeCardAction.mockResolvedValueOnce({ kind: "unauthorized" });
  press();
  await waitFor(() => expect(issue).toHaveBeenCalledWith("unauthorized"));
  expect(account.readPermalinkPost).toHaveBeenCalledOnce();
});

test("an earlier account cannot issue a read or retire the new login", async () => {
  const fixture = setup();
  const { account, owner, issue } = fixture;
  account.executeCardAction.mockImplementation(async () => {
    owner.abort();
    return { kind: "unauthorized" };
  });
  render(<Timeline fixture={fixture} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  });
  expect(issue).not.toHaveBeenCalled();
  expect(account.readPermalinkPost).not.toHaveBeenCalled();
});

test("a lost reply receipt checks the reply itself and reports a concurrent edit", async () => {
  const fixture = setup();
  const { account, commands } = fixture;
  const reply = { ...bot, id: "r".repeat(26), rootId: bot.id };
  const stop = commands.subscribe(reply.id, () => {});
  account.executeCardAction.mockRejectedValueOnce(new Error("lost reply"));
  account.readPermalinkPost.mockResolvedValueOnce({
    ...reply,
    updateAt: 42,
    cards: [],
  });
  await commands.send(reply, button.id, true);
  expect(account.executeCardAction.mock.calls).toEqual([[reply.id, button.id]]);
  expect(commands.state(reply.id)?.phase).toBe("changed");
  stop();
  expect(commands.state(reply.id)?.phase).toBe("changed");
});

test("the bot can remove the chosen action before the response without moving focus back", async () => {
  const fixture = setup();
  const { account } = fixture;
  let finish!: () => void;
  account.executeCardAction.mockReturnValue(
    new Promise((resolve) => {
      finish = () => resolve({ kind: "accepted" });
    }),
  );
  const view = render(
    <>
      <Timeline fixture={fixture} />
      <input aria-label="Draft" />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  const draft = screen.getByRole("textbox");
  draft.focus();
  const edited = {
    ...bot,
    updateAt: 42,
    cards: [
      {
        fields: [],
        text: "✓ Anna",
        actions: [{ ...button, id: "other", name: "Nikita" }],
      },
    ],
  };
  account.readPermalinkPost.mockResolvedValue(edited);
  view.rerender(
    <>
      <Timeline fixture={fixture} post={edited} />
      <input aria-label="Draft" />
    </>,
  );
  const nikita = screen.getByRole("button", { name: "Nikita" });
  expect(nikita.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(nikita);
  await act(async () => finish());
  expect(account.executeCardAction).toHaveBeenCalledOnce();
  expect(nikita.getAttribute("aria-disabled")).toBe("false");
  expect(document.activeElement).toBe(draft);
});

test("returning to a card after a failed verification still requires only a read", async () => {
  const fixture = setup();
  const { account, commands } = fixture;
  account.executeCardAction.mockResolvedValueOnce({ kind: "unconfirmed" });
  account.readPermalinkPost.mockRejectedValueOnce(new Error("network"));
  const view = render(<Timeline fixture={fixture} />);
  fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  await screen.findByText("Check card");
  view.unmount();
  expect(commands.state(bot.id)?.target).toEqual({
    createAt: bot.createAt,
    rootId: bot.rootId,
    id: bot.id,
    channelId: bot.channelId,
    updateAt: bot.updateAt,
  });
  render(<Timeline fixture={fixture} />);
  fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  fireEvent.click(screen.getByRole("button", { name: "Check card" }));
  await screen.findByText(/The card is unchanged/);
  expect(account.executeCardAction).toHaveBeenCalledOnce();
  expect(account.readPermalinkPost).toHaveBeenCalledTimes(2);
});

test("an existing live region survives the removal of the final card", async () => {
  const fixture = setup();
  const { account } = fixture;
  let release!: () => void;
  const edited = { ...bot, updateAt: 42, cards: [] };
  account.executeCardAction.mockReturnValue(
    new Promise((resolve) => {
      release = () => resolve({ kind: "unconfirmed" });
    }),
  );
  account.readPermalinkPost.mockResolvedValue(edited);
  const view = render(<Timeline fixture={fixture} />);
  const status = view.container.querySelector(".published-command-note");
  expect(status?.textContent).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  view.rerender(<Timeline fixture={fixture} post={edited} />);
  await act(async () => release());
  expect(screen.getByText(/The card changed/)).toBe(status);
  expect(screen.queryByRole("button", { name: "Anna" })).toBeNull();
});

test("stale views stay locked after the verified row advances", async () => {
  const fixture = setup();
  const { account } = fixture;
  const edited = {
    ...bot,
    updateAt: 42,
    cards: [
      { fields: [], actions: [{ ...button, id: "other", name: "Nikita" }] },
    ],
  };
  account.readPermalinkPost.mockResolvedValue(edited);
  const view = render(
    <>
      <Timeline fixture={fixture} />
      <Timeline fixture={fixture} />
    </>,
  );
  const [first, other] = screen.getAllByRole("button", { name: "Anna" });
  await act(async () => {
    fireEvent.click(first);
  });
  expect(other.getAttribute("aria-disabled")).toBe("true");
  view.rerender(
    <>
      <Timeline fixture={fixture} post={edited} />
      <Timeline fixture={fixture} />
    </>,
  );
  fireEvent.click(other);
  expect(account.executeCardAction).toHaveBeenCalledOnce();
  expect(
    screen
      .getByRole("button", { name: "Nikita" })
      .getAttribute("aria-disabled"),
  ).toBe("false");
});

test("a team round trip keeps the pending command and its read retry", async () => {
  const { account, commands, issue } = setup();
  let release!: () => void;
  account.executeCardAction.mockReturnValue(
    new Promise((resolve) => {
      release = () => resolve({ kind: "unconfirmed" });
    }),
  );
  account.readPermalinkPost.mockRejectedValueOnce(new Error("network"));
  const pending = commands.send(bot, button.id, true);
  const next = cardCommandsFor(account, issue);
  await next.send(bot, button.id, true);
  release();
  await pending;
  expect(next.state(bot.id)?.phase).toBe("failed");
  await next.retryRead(bot.id);
  expect(account.executeCardAction).toHaveBeenCalledOnce();
  expect(account.readPermalinkPost).toHaveBeenCalledTimes(2);
});

test.each([true, false])(
  "retained rows respect completed reads when unmounted before verification=%s",
  async (before) => {
    const fixture = setup();
    const { account, commands } = fixture;
    let finish!: () => void;
    const edited = { ...bot, updateAt: 42, cards: [] };
    account.readPermalinkPost.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(edited);
      }),
    );
    const view = render(<Timeline fixture={fixture} />);
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
    await waitFor(() =>
      expect(account.readPermalinkPost).toHaveBeenCalledOnce(),
    );
    if (before) view.unmount();
    await act(async () => finish());
    if (!before) view.unmount();
    expect(commands.state(bot.id)).toBeUndefined();
    render(<Timeline fixture={fixture} />);
    const stale = screen.getByRole("button", { name: "Anna" });
    expect(stale.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(stale);
    await commands.send(bot, button.id, true);
    expect(account.executeCardAction).toHaveBeenCalledOnce();
  },
);

test("returning after an uncertain command still warns about resubmission", async () => {
  const fixture = setup();
  const { account } = fixture;
  let finish!: () => void;
  account.executeCardAction.mockResolvedValueOnce({ kind: "unconfirmed" });
  account.readPermalinkPost.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve(bot);
    }),
  );
  const view = render(<Timeline fixture={fixture} />);
  fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  await waitFor(() => expect(account.readPermalinkPost).toHaveBeenCalledOnce());
  view.unmount();
  await act(async () => finish());
  render(<Timeline fixture={fixture} />);
  expect(screen.getByText(/Pressing again will send it again/)).toBeTruthy();
  expect(account.executeCardAction).toHaveBeenCalledOnce();
});

test("an offline press cannot erase an earlier lost-receipt warning", async () => {
  const fixture = setup();
  const { account } = fixture;
  account.executeCardAction.mockResolvedValueOnce({ kind: "unconfirmed" });
  const view = render(<Timeline fixture={fixture} />);
  const press = () =>
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  press();
  await screen.findByText(/Pressing again/);
  view.rerender(<Timeline fixture={fixture} online={false} />);
  press();
  expect(screen.getByText(/Offline. The command/).textContent).toContain(
    "Pressing again",
  );
  view.unmount();
  render(<Timeline fixture={fixture} />);
  expect(screen.getByText(/Pressing again/).textContent).not.toContain(
    "Offline",
  );
  expect(account.executeCardAction).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "same-timestamp button removal guards both stale views, remount=%s",
  async (remount) => {
    const fixture = setup();
    const { account, commands } = fixture;
    const edited = { ...bot, cards: [] };
    let finish!: () => void;
    account.readPermalinkPost.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(edited);
      }),
    );
    const view = render(
      <>
        <Timeline fixture={fixture} />
        <Timeline fixture={fixture} />
      </>,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Anna" })[0]);
    await waitFor(() =>
      expect(account.readPermalinkPost).toHaveBeenCalledOnce(),
    );
    if (remount) view.unmount();
    await act(async () => finish());
    if (remount) render(<Timeline fixture={fixture} />);
    for (const stale of screen.getAllByRole("button", { name: "Anna" })) {
      expect(stale.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(stale);
    }
    await commands.send(bot, button.id, true);
    expect(account.executeCardAction).toHaveBeenCalledOnce();
    expect(commands.blocked({ ...bot, updateAt: 42 })).toBe(false);
  },
);

test("a later history observation restores a removed button at the same timestamp", async () => {
  const fixture = setup();
  const version = (dispatch: number) => ({
    ...bot,
    cardRevision: { updateAt: 41, dispatch },
  });
  fixture.account.readPermalinkPost.mockResolvedValueOnce({
    ...version(2),
    cards: [],
  });
  const view = render(<Timeline fixture={fixture} post={version(1)} />);
  const press = () =>
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  await act(async () => {
    press();
  });
  press();
  expect(fixture.account.executeCardAction).toHaveBeenCalledOnce();
  view.rerender(<Timeline fixture={fixture} post={version(3)} />);
  await act(async () => {
    press();
  });
  expect(fixture.account.executeCardAction).toHaveBeenCalledTimes(2);
});

test.each(["Anna", "Nikita"])(
  "an equal-time edit retains the action ID with the label %s",
  async (name) => {
    const fixture = setup();
    const edited = {
      ...bot,
      cards: [
        { fields: [], text: "Checked in", actions: [{ ...button, name }] },
      ],
    };
    fixture.account.executeCardAction.mockResolvedValueOnce({
      kind: "unconfirmed",
    });
    fixture.account.readPermalinkPost.mockResolvedValue(edited);
    const view = render(<Timeline fixture={fixture} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Anna" }));
    });
    expect(screen.getByText(/The card changed/)).toBeTruthy();
    await fixture.commands.send(bot, button.id, true);
    expect(fixture.account.executeCardAction).toHaveBeenCalledOnce();
    view.rerender(<Timeline fixture={fixture} post={edited} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
    expect(fixture.account.executeCardAction).toHaveBeenCalledTimes(2);
  },
);

test("waiting keeps the button label through verification and announces progress outside the layout", async () => {
  const fixture = setup();
  let submit!: () => void;
  let verify!: () => void;
  fixture.account.executeCardAction.mockReturnValueOnce(
    new Promise((resolve) => {
      submit = () => resolve({ kind: "accepted" });
    }),
  );
  fixture.account.readPermalinkPost.mockReturnValueOnce(
    new Promise((resolve) => {
      verify = () => resolve(bot);
    }),
  );
  render(<Timeline fixture={fixture} />);
  const first = screen.getByRole("button", { name: "Anna" });
  fireEvent.click(first);
  const progress = screen
    .getByText("Sending…")
    .closest("[role=status]") as HTMLElement;
  expect(progress.classList.contains("post-action-announcement")).toBe(true);
  expect(first.getAttribute("aria-busy")).toBe("true");
  await act(async () => submit());
  expect(progress.textContent).toBe("Checking the card…");
  expect(screen.getByRole("button", { name: "Anna" })).toBe(first);
  expect(first.getAttribute("aria-busy")).toBe("true");
  expect(first.getAttribute("aria-disabled")).toBe("true");
  await act(async () => verify());
  expect(first.hasAttribute("aria-busy")).toBe(false);
  expect(screen.getByText("The bot accepted the command.")).toBe(progress);
  expect(progress.classList.contains("post-action-announcement")).toBe(false);
});

test("an uncertain command survives a missing post and a later restoration", async () => {
  const fixture = setup();
  const { account, commands } = fixture;
  account.executeCardAction.mockResolvedValueOnce({ kind: "unconfirmed" });
  account.readPermalinkPost.mockResolvedValueOnce(null);
  const view = render(<Timeline fixture={fixture} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  });
  expect(commands.blocked(bot)).toBe(true);
  view.unmount();
  const restored = { ...bot, cardRevision: { updateAt: 41, dispatch: 2 } };
  render(<Timeline fixture={fixture} post={restored} />);
  expect(screen.getByText(/^The bot may have run the command/)).toBeTruthy();
  expect(
    screen.queryByText(
      /unavailable|no longer available|The card changed|card is unchanged/,
    ),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Anna" }).getAttribute("aria-disabled"),
  ).toBe("false");
  expect(account.executeCardAction).toHaveBeenCalledOnce();
});

test("a body-only edit does not count as a card edit after a lost receipt", async () => {
  const fixture = setup();
  const updated = {
    ...bot,
    message: "Rescheduled",
    updateAt: 42,
    cards: structuredClone(bot.cards),
  };
  fixture.account.executeCardAction.mockResolvedValueOnce({
    kind: "unconfirmed",
  });
  fixture.account.readPermalinkPost.mockResolvedValueOnce(updated);
  const view = render(<Timeline fixture={fixture} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  });
  expect(fixture.commands.blocked(bot)).toBe(true);
  view.rerender(<Timeline fixture={fixture} post={updated} />);
  expect(screen.getByText(/The card is unchanged/)).toBeTruthy();
  expect(fixture.commands.blocked(updated)).toBe(false);
});

test("a second action cannot settle an earlier lost receipt on the same post", async () => {
  const fixture = setup();
  const { account } = fixture;
  const other = { ...button, id: "other", name: "Nikita" };
  const both = { ...bot, cards: [{ fields: [], actions: [button, other] }] };
  account.readPermalinkPost.mockResolvedValue(both);
  account.executeCardAction.mockResolvedValueOnce({ kind: "unconfirmed" });
  const first = render(<Timeline fixture={fixture} post={both} />);
  const press = async (name: string) =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  await press("Anna");
  expect(screen.getByText(/Pressing again/)).toBeTruthy();
  await press("Nikita");
  expect(screen.getByText(/Pressing again/).textContent).toContain("Anna");
  first.unmount();
  const view = render(<Timeline fixture={fixture} post={both} />);
  expect(screen.getByText(/Pressing again/).textContent).toContain("Anna");
  view.rerender(
    <Timeline
      fixture={fixture}
      post={{ ...both, cards: [{ fields: [], actions: [other] }] }}
    />,
  );
  expect(screen.queryByText(/Pressing again/)).toBeNull();
  view.rerender(<Timeline fixture={fixture} post={both} />);
  expect(screen.getByText(/Pressing again/).textContent).toContain("Anna");
  await press("Anna");
  expect(screen.queryByText(/Pressing again/)).toBeNull();
  expect(account.executeCardAction.mock.calls).toEqual([
    [bot.id, button.id],
    [bot.id, other.id],
    [bot.id, button.id],
  ]);
});

test("two missing receipts are cleared independently, even after a label edit", async () => {
  const fixture = setup();
  const { account } = fixture;
  const other = { ...button, id: "other", name: "Nikita" };
  const both = { ...bot, cards: [{ fields: [], actions: [button, other] }] };
  account.readPermalinkPost.mockResolvedValue(both);
  account.executeCardAction
    .mockResolvedValueOnce({ kind: "unconfirmed" })
    .mockResolvedValueOnce({ kind: "unconfirmed" });
  const view = render(<Timeline fixture={fixture} post={both} />);
  const press = async (name: string) =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  await press("Anna");
  await press("Nikita");
  expect(screen.getByText(/Pressing again/).textContent).toContain(
    "“Anna”, “Nikita”",
  );
  await press("Nikita");
  const renamed = {
    ...both,
    updateAt: 42,
    cards: [{ fields: [], actions: [{ ...button, name: "Anya" }, other] }],
  };
  view.rerender(<Timeline fixture={fixture} post={renamed} />);
  expect(screen.getByText(/Pressing again/).textContent).toContain("“Anya”");
  expect(screen.getByText(/Pressing again/).textContent).not.toContain(
    "Nikita",
  );
});

test("a refusal does not resolve an earlier lost receipt when the action returns", async () => {
  const fixture = setup();
  const { account } = fixture;
  const removed = { ...bot, updateAt: 42, cards: [] };
  const restored = { ...bot, updateAt: 43 };
  account.executeCardAction
    .mockResolvedValueOnce({ kind: "unconfirmed" })
    .mockResolvedValueOnce({ kind: "unavailable" });
  account.readPermalinkPost
    .mockResolvedValueOnce(bot)
    .mockResolvedValueOnce(removed);
  const view = render(<Timeline fixture={fixture} />);
  const press = async () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Anna" }));
    });
  await press();
  expect(screen.getByText(/Pressing again/)).toBeTruthy();
  await press();
  expect(screen.getByText(/no longer available/)).toBeTruthy();
  view.rerender(<Timeline fixture={fixture} post={removed} />);
  view.unmount();
  render(<Timeline fixture={fixture} post={restored} />);
  expect(screen.getByText(/Pressing again/).textContent).toContain("Anna");
  expect(
    screen.getByRole("button", { name: "Anna" }).getAttribute("aria-disabled"),
  ).toBe("false");
  expect(account.executeCardAction).toHaveBeenCalledTimes(2);
});

const stage = {
  kind: "options" as const,
  name: "Stage",
  id: "stage",
  disabled: false,
  options: [
    { text: "Test", value: "dev" },
    { text: "Test", value: "qa" },
    { text: "Live", value: "live" },
  ],
};
function withStage(
  action: typeof stage & { defaultOption?: string } = stage,
): LocalPost {
  return { ...bot, cards: [{ fields: [], actions: [button, action] }] };
}
test("a reply menu locks both surfaces, commits after confirmation and allows a deliberate repeat", async () => {
  const fixture = setup();
  const post = { ...withStage(), rootId: "r".repeat(26) };
  const { account } = fixture;
  let finish!: () => void;
  account.readPermalinkPost.mockResolvedValue(post).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve(post);
    }),
  );
  const view = render(
    <>
      <Timeline fixture={fixture} post={post} />
      <Timeline fixture={fixture} post={post} />
    </>,
  );
  const [first, other] = screen.getAllByRole("button", { name: "Stage" });
  fireEvent.click(first);
  expect(screen.getAllByRole("option")).toHaveLength(3);
  expect(screen.queryByRole("option", { selected: true })).toBeNull();
  const list = screen.getByRole("listbox");
  fireEvent.keyDown(list, { key: "ArrowDown" });
  await act(async () => {
    fireEvent.keyDown(list, { key: "Enter" });
  });
  expect(account.executeCardAction.mock.calls).toEqual([
    [post.id, stage.id, "qa"],
  ]);
  expect(document.activeElement).toBe(first);
  expect(first.textContent).toBe("Stage");
  expect(first.getAttribute("aria-busy")).toBe("true");
  fireEvent.click(other);
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "Anna" })[1]);
  expect(account.executeCardAction).toHaveBeenCalledOnce();
  await act(async () => finish());
  expect(other.textContent).toBe("Stage: Test");
  fireEvent.click(other);
  const items = screen.getAllByRole("option");
  expect(screen.getByRole("option", { selected: true })).toBe(items[1]);
  await act(async () => {
    fireEvent.click(items[1]);
  });
  expect(account.executeCardAction.mock.calls).toEqual([
    [post.id, stage.id, "qa"],
    [post.id, stage.id, "qa"],
  ]);
  await act(async () => {
    fireEvent.click(screen.getAllByRole("button", { name: "Anna" })[0]);
  });
  view.unmount();
  render(<Timeline fixture={fixture} post={post} />);
  expect(screen.getByRole("button", { name: /^Stage/ }).textContent).toBe(
    "Stage: Test",
  );
});

test("cancel, changed values with the same labels, and disabled menus cannot send", () => {
  const fixture = setup();
  const action = { ...stage, defaultOption: "qa" };
  const show = (menu: typeof action) => (
    <Timeline fixture={fixture} post={withStage(menu)} />
  );
  const view = render(show(action));
  const control = screen.getByRole("button", { name: /^Stage/ });
  fireEvent.click(control);
  expect(screen.getByRole("option", { selected: true })).toBe(
    screen.getAllByRole("option")[1],
  );
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  expect(document.activeElement).toBe(control);
  fireEvent.click(control);
  view.rerender(
    show({
      ...action,
      options: [{ text: "Test", value: "new" }, ...stage.options.slice(1)],
    }),
  );
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(control);
  view.rerender(show({ ...action, disabled: true }));
  fireEvent.click(control);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(fixture.account.executeCardAction).not.toHaveBeenCalled();
});

test.each(["unconfirmed", "unavailable"])(
  "an %s choice preserves the previous selection and never resends",
  async (kind) => {
    const fixture = setup();
    const post = withStage({ ...stage, defaultOption: "live" });
    fixture.account.readPermalinkPost.mockResolvedValue(post);
    fixture.account.executeCardAction.mockResolvedValueOnce({ kind });
    render(<Timeline fixture={fixture} post={post} />);
    const control = screen.getByRole("button", { name: /^Stage/ });
    fireEvent.click(control);
    await act(async () => {
      fireEvent.click(screen.getAllByRole("option")[0]);
    });
    expect(control.textContent).toBe("Stage: Live");
    expect(fixture.account.executeCardAction).toHaveBeenCalledOnce();
    expect(fixture.account.readPermalinkPost).toHaveBeenCalledOnce();
    expect(
      screen.getByText(
        kind === "unconfirmed"
          ? /The card is unchanged/
          : /no longer available/,
      ),
    ).toBeTruthy();
  },
);

test("an accepted option survives read retry, then yields to the bot's new default", async () => {
  const fixture = setup();
  const post = withStage();
  const { account, commands } = fixture;
  account.readPermalinkPost
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue(post);
  render(<Timeline fixture={fixture} post={post} />);
  const control = screen.getByRole("button", { name: "Stage" });
  fireEvent.click(control);
  await act(async () => {
    fireEvent.click(screen.getByRole("option", { name: "Live" }));
  });
  expect(control.textContent).toBe("Stage");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Check card" }));
  });
  expect(control.textContent).toBe("Stage: Live");
  expect(account.executeCardAction).toHaveBeenCalledOnce();
  const edited = withStage({ ...stage, defaultOption: "dev" });
  account.readPermalinkPost.mockResolvedValueOnce(edited);
  await act(async () => commands.send(post, stage.id, true, 1));
  expect(commands.selection(edited, stage.id)).toBeUndefined();
  expect(commands.blocked(post)).toBe(true);
});

test("removing an open selector restores focus to its post without executing it", () => {
  const fixture = setup();
  const view = render(<Timeline fixture={fixture} post={withStage()} />);
  fireEvent.click(screen.getByRole("button", { name: "Stage" }));
  expect(screen.getByRole("listbox")).toBe(document.activeElement);
  view.rerender(<Timeline fixture={fixture} post={{ ...bot, updateAt: 42 }} />);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement?.getAttribute("data-post-id")).toBe(bot.id);
  expect(fixture.account.executeCardAction).not.toHaveBeenCalled();
});

test("a legacy touch tap outside the picker dismisses it without sending or clicking through", () => {
  vi.stubGlobal("PointerEvent", undefined);
  const original = Element.prototype.toggleAttribute;
  Reflect.deleteProperty(Element.prototype, "toggleAttribute");
  try {
    const fixture = setup();
    render(<Timeline fixture={fixture} post={withStage()} />);
    const trigger = screen.getByRole("button", { name: "Stage" });
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 200, 320, 100),
    );
    const outside = { identifier: 4, clientX: 120, clientY: 100 };
    const inside = { ...outside, clientY: 240 };
    const touch = (point: typeof outside) =>
      fireEvent.touchStart(dialog, { touches: [point] });
    const release = (point: typeof outside) => {
      fireEvent.touchEnd(dialog, { touches: [], changedTouches: [point] });
      fireEvent.mouseDown(dialog, { button: 0, clientX: 120, clientY: 100 });
      fireEvent.mouseUp(dialog, { button: 0, clientX: 120, clientY: 100 });
      fireEvent.click(dialog, { detail: 1, clientX: 120, clientY: 100 });
    };
    touch(inside);
    release(outside);
    touch(outside);
    release(inside);
    touch(outside);
    fireEvent.touchCancel(dialog);
    release(outside);
    touch(outside);
    fireEvent.touchMove(dialog, { touches: [{ ...outside, clientY: 45 }] });
    release(outside);
    expect(screen.getByRole("dialog")).toBe(dialog);
    touch(outside);
    release(outside);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(fixture.account.executeCardAction).not.toHaveBeenCalled();
  } finally {
    Element.prototype.toggleAttribute = original;
    vi.unstubAllGlobals();
  }
});

test("a newer equal-time card change retires the choice even if the original card returns", async () => {
  const fixture = setup();
  const post = withStage({ ...stage, defaultOption: "dev" });
  const version = (dispatch: number, cards = post.cards) => ({
    ...post,
    cards,
    cardRevision: { updateAt: post.updateAt, dispatch },
  });
  const show = (dispatch: number, cards = post.cards) => (
    <Timeline fixture={fixture} post={version(dispatch, cards)} />
  );
  fixture.account.readPermalinkPost.mockResolvedValueOnce(version(2));
  const view = render(show(1));
  const selected = () =>
    screen.getByRole("button", { name: /^Stage/ }).textContent;
  fireEvent.click(screen.getByRole("button", { name: /^Stage/ }));
  await act(async () => {
    fireEvent.click(screen.getByRole("option", { name: "Live" }));
  });
  view.rerender(show(4));
  expect(selected()).toBe("Stage: Live");
  view.rerender(show(3, []));
  view.rerender(show(4));
  expect(selected()).toBe("Stage: Live");
  view.rerender(show(5, withStage({ ...stage, defaultOption: "qa" }).cards));
  view.rerender(show(6));
  expect(selected()).toBe("Stage: Test");
});

test.each([
  [false, 4],
  [true, 4],
  [true, 1],
] as const)(
  "a first pending choice respects intervening card changes (%s, read %i)",
  async (changed, dispatch) => {
    const fixture = setup();
    const post = withStage({ ...stage, defaultOption: "dev" });
    const version = (dispatch: number, cards = post.cards) => ({
      ...post,
      cards,
      cardRevision: { updateAt: post.updateAt, dispatch },
    });
    const show = (dispatch: number, cards = post.cards) => (
      <Timeline fixture={fixture} post={version(dispatch, cards)} />
    );
    let finish!: () => void;
    fixture.account.readPermalinkPost.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(version(dispatch));
      }),
    );
    const view = render(show(1));
    const control = screen.getByRole("button", { name: /^Stage/ });
    fireEvent.click(control);
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: "Live" }));
    });
    view.rerender(show(2, changed ? [] : post.cards));
    view.rerender(show(3));
    await act(async () => finish());
    expect(screen.getByRole("button", { name: /^Stage/ }).textContent).toBe(
      changed ? "Stage: Test" : "Stage: Live",
    );
    expect(fixture.commands.blocked(version(2, []))).toBe(true);
  },
);

test("committed observations retire restored choices while both views are closed", async () => {
  const fixture = setup();
  const post = withStage({ ...stage, defaultOption: "dev" });
  const version = (dispatch: number, cards = post.cards) => ({
    ...post,
    cards,
    cardRevision: { updateAt: post.updateAt, dispatch },
  });
  const commit = (dispatch: number, cards = post.cards) =>
    fixture.changes.notify(post.channelId, undefined, [
      { ...version(dispatch, cards), kind: "save" },
    ]);
  fixture.account.readPermalinkPost.mockResolvedValueOnce(version(2));
  await fixture.commands.send(version(1), stage.id, true, 2);
  commit(3);
  const view = render(<Timeline fixture={fixture} post={version(3)} />);
  expect(screen.getByRole("button", { name: /^Stage/ }).textContent).toBe(
    "Stage: Live",
  );
  view.unmount();
  commit(4, withStage({ ...stage, defaultOption: "qa" }).cards);
  commit(5);
  render(<Timeline fixture={fixture} post={version(5)} />);
  expect(screen.getByRole("button", { name: /^Stage/ }).textContent).toBe(
    "Stage: Test",
  );
});

test("choosing from a matching older projection preserves the latest committed order", async () => {
  const fixture = setup();
  const post = withStage({ ...stage, defaultOption: "dev" });
  const version = (dispatch: number, cards = post.cards) => ({
    ...post,
    cards,
    cardRevision: { updateAt: post.updateAt, dispatch },
  });
  const edited = version(3, withStage({ ...stage, defaultOption: "qa" }).cards);
  const restored = version(4);
  const { commands, account, changes } = fixture;
  account.readPermalinkPost.mockResolvedValueOnce(version(2));
  await commands.send(version(1), stage.id, true, 2);
  for (const row of [edited, restored])
    changes.notify(post.channelId, undefined, [{ ...row, kind: "save" }]);
  expect(commands.selection(restored, stage.id)).toBeUndefined();
  let confirm!: () => void;
  account.readPermalinkPost.mockReturnValueOnce(
    new Promise((resolve) => {
      confirm = () => resolve(restored);
    }),
  );
  const pending = commands.send(version(2), stage.id, true, 2);
  commands.observe(edited);
  commands.observe(restored);
  confirm();
  await pending;
  expect(commands.selection(restored, stage.id)).toBe(2);
});

test.each([false, true])(
  "the open card picker closes on a committed edit before the row catches up (prior receipt: %s)",
  async (prior) => {
    const fixture = setup();
    const post = {
      ...withStage(),
      cardRevision: { updateAt: 41, dispatch: 1 },
    };
    const view = render(<Timeline fixture={fixture} post={post} />);
    if (prior) {
      fixture.account.readPermalinkPost.mockResolvedValue(post);
      await act(async () => fixture.commands.send(post, stage.id, true, 0));
      fixture.account.executeCardAction.mockClear();
    }
    const trigger = screen.getByRole("button", { name: /^Stage/ });
    fireEvent.click(trigger);
    expect(screen.getByRole("option", { name: "Live" })).toBeTruthy();
    const edited = {
      ...withStage({ ...stage, options: stage.options.slice(0, 2) }),
      cardRevision: { updateAt: 41, dispatch: 2 },
    };
    act(() =>
      fixture.changes.notify(post.channelId, undefined, [
        { ...edited, kind: "save" },
      ]),
    );
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    await fixture.commands.send(post, stage.id, true, 2);
    expect(fixture.account.executeCardAction).not.toHaveBeenCalled();
    view.rerender(<Timeline fixture={fixture} post={edited} />);
    fireEvent.click(trigger);
    expect(screen.getAllByRole("option")).toHaveLength(2);
  },
);

test("an edit and restoration in one turn invalidate the open choice before React renders", async () => {
  const fixture = setup();
  const post = { ...withStage(), cardRevision: { updateAt: 41, dispatch: 1 } };
  fixture.account.readPermalinkPost.mockResolvedValue(post);
  render(<Timeline fixture={fixture} post={post} />);
  const trigger = screen.getByRole("button", { name: "Stage" });
  fireEvent.click(trigger);
  const oldChoice = screen.getByRole("option", { name: "Live" });
  const commit = (dispatch: number, cards = post.cards) =>
    fixture.changes.notify(post.channelId, undefined, [
      {
        ...post,
        kind: "save",
        cards,
        cardRevision: { updateAt: 41, dispatch },
      },
    ]);
  act(() => commit(2));
  expect(oldChoice.isConnected).toBe(true);
  act(() => {
    commit(
      3,
      withStage({ ...stage, options: stage.options.slice(0, 2) }).cards,
    );
    commit(4);
  });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  const reopened = screen.getByRole("option", { name: "Live" });
  act(() => {
    commit(
      5,
      withStage({ ...stage, options: stage.options.slice(0, 2) }).cards,
    );
    commit(6);
    fireEvent.click(reopened);
  });
  expect(fixture.account.executeCardAction).not.toHaveBeenCalled();
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("option", { name: "Live" }));
  await waitFor(() =>
    expect(fixture.account.executeCardAction).toHaveBeenCalledWith(
      post.id,
      stage.id,
      "live",
    ),
  );
});

test("a legacy primary mouse press must start and finish outside the picker", () => {
  vi.stubGlobal("PointerEvent", undefined);
  try {
    const fixture = setup();
    render(<Timeline fixture={fixture} post={withStage()} />);
    const trigger = screen.getByRole("button", { name: "Stage" });
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 200, 320, 100),
    );
    const mouse = (from: number, to: number, button = 0) => {
      fireEvent.mouseDown(dialog, { button, clientX: 120, clientY: from });
      fireEvent.mouseUp(dialog, { button, clientX: 120, clientY: to });
      fireEvent.click(dialog, { button, detail: 1, clientX: 120, clientY: to });
    };
    mouse(240, 100);
    mouse(100, 240);
    mouse(100, 100, 2);
    expect(screen.getByRole("dialog")).toBe(dialog);
    mouse(100, 100);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(fixture.account.executeCardAction).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("an ordinary button receipt keeps observing commits before the first selector appears", async () => {
  const fixture = setup();
  const { commands, changes, account } = fixture;
  const leave = commands.openingChannel(bot.channelId);
  const view = render(<Timeline fixture={fixture} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  });
  const first = { ...withStage(), cardRevision: { updateAt: 41, dispatch: 2 } };
  const edited = {
    ...withStage({ ...stage, options: stage.options.slice(0, 2) }),
    cardRevision: { updateAt: 41, dispatch: 3 },
  };
  const change = { ...edited, kind: "save" as const };
  act(() => {
    commands.committed(bot.channelId, change);
    changes.notify(bot.channelId, undefined, [change]);
  });
  view.rerender(<Timeline fixture={fixture} post={first} />);
  const trigger = screen.getByRole("button", { name: "Stage" });
  fireEvent.click(trigger);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(account.executeCardAction).toHaveBeenCalledOnce();
  view.rerender(<Timeline fixture={fixture} post={edited} />);
  fireEvent.click(trigger);
  expect(screen.getAllByRole("option")).toHaveLength(2);
  leave();
});

test("a late empty confirmation preserves the latest committed options", async () => {
  const fixture = setup();
  const { commands, changes, account } = fixture;
  const post = withStage();
  const revision = (dispatch: number, cards = post.cards) => ({
    ...post,
    cards,
    cardRevision: { updateAt: 41, dispatch },
  });
  let finish!: () => void;
  account.readPermalinkPost.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(null);
      }),
  );
  const view = render(<Timeline fixture={fixture} post={revision(1)} />);
  const trigger = screen.getByRole("button", { name: "Stage" });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("option", { name: "Live" }));
  await waitFor(() => expect(account.readPermalinkPost).toHaveBeenCalledOnce());
  view.rerender(<Timeline fixture={fixture} post={revision(2)} />);
  const latest = revision(
    3,
    withStage({ ...stage, options: stage.options.slice(0, 2) }).cards,
  );
  await act(async () => {
    changes.notify(post.channelId, undefined, [{ ...latest, kind: "save" }]);
    finish();
  });
  await commands.send(revision(2), stage.id, true, 2);
  expect(account.executeCardAction).toHaveBeenCalledOnce();
  fireEvent.click(trigger);
  expect(screen.queryByRole("listbox")).toBeNull();
  view.rerender(<Timeline fixture={fixture} post={latest} />);
  fireEvent.click(trigger);
  expect(screen.getAllByRole("option")).toHaveLength(2);
});

test.each(["before", "after"])(
  "a card-only point update %s mount keeps the stored body timestamp",
  async (when) => {
    const fixture = setup();
    const { commands, changes, account } = fixture;
    const leave = commands.openingChannel(bot.channelId);
    const old = { ...withStage(), cardRevision: { updateAt: 41, dispatch: 1 } };
    const current = {
      ...withStage({ ...stage, options: stage.options.slice(0, 2) }),
      cardRevision: { updateAt: 42, dispatch: 2 },
    };
    const update = () => {
      const row = {
        ...current,
        kind: "save" as const,
        updateAt: 42,
        cachedProjection: true as const,
      };
      commands.committed(bot.channelId, row);
      changes.notify(bot.channelId, undefined, [row]);
    };
    if (when === "before") update();
    const view = render(<Timeline fixture={fixture} post={old} />);
    const trigger = screen.getByRole("button", { name: "Stage" });
    if (when === "after") {
      fireEvent.click(trigger);
      expect(screen.getAllByRole("option")).toHaveLength(3);
      act(update);
    }
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    account.readPermalinkPost.mockResolvedValue(current);
    view.rerender(<Timeline fixture={fixture} post={current} />);
    expect(trigger.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(trigger);
    await act(async () => fireEvent.click(screen.getAllByRole("option")[1]));
    expect(account.executeCardAction).toHaveBeenCalledWith(
      bot.id,
      stage.id,
      "qa",
    );
    expect(trigger.textContent).toBe("Stage: Test");
    leave();
  },
);

test.each(["removed", "current", "changed during lookup"])(
  "bounded history rechecks the first evicted menu locally (%s)",
  async (mode) => {
    const fixture = setup();
    const { commands, account } = fixture;
    const leave = commands.openingChannel(bot.channelId);
    const old = { ...withStage(), cardRevision: { updateAt: 41, dispatch: 1 } };
    const removed = {
      ...bot,
      cards: [],
      cardRevision: { updateAt: 41, dispatch: 2 },
    };
    commands.committed(bot.channelId, {
      ...(mode === "removed" ? removed : old),
      kind: "save",
    });
    for (let i = 0; i < localHistoryWindowLimit; i++) {
      const text = { ...removed, id: String(i) };
      commands.committed(bot.channelId, { ...text, kind: "save" });
      commands.observe(text);
    }
    expect(account.readSavedPost).not.toHaveBeenCalled();
    let resolve!: (row: LocalPost) => void;
    account.readSavedPost.mockReturnValueOnce(
      new Promise<LocalPost>((done) => {
        resolve = done;
      }),
    );
    render(<Timeline fixture={fixture} post={old} />);
    const trigger = screen.getByRole("button", { name: "Stage" });
    expect(account.readSavedPost).toHaveBeenCalledExactlyOnceWith(
      bot.channelId,
      bot.id,
    );
    fireEvent.click(trigger);
    expect(screen.queryByRole("listbox")).toBeNull();
    if (mode === "changed during lookup")
      act(() =>
        fixture.changes.notify(bot.channelId, undefined, [
          { ...removed, kind: "save" },
        ]),
      );
    await act(async () => resolve(mode === "removed" ? removed : old));
    fireEvent.click(trigger);
    expect(Boolean(screen.queryByRole("listbox"))).toBe(mode === "current");
    expect(account.executeCardAction).not.toHaveBeenCalled();
    expect(account.readPermalinkPost).not.toHaveBeenCalled();
    leave();
  },
);

const directoryPost: LocalPost = {
  ...bot,
  cards: [
    {
      fields: [],
      actions: [
        button,
        { id: "assign", kind: "users", name: "Assign", disabled: false },
        { id: "notify", kind: "channels", name: "Notify", disabled: false },
      ],
    },
  ],
};
const people = ["anna", "orlova"].map((username, i) => ({
  kind: "user",
  id: "ab"[i].repeat(26),
  username,
  label: "Anna Orlova",
}));
const room = {
  kind: "channel",
  id: "r".repeat(26),
  name: "staff",
  label: "Team",
  private: true,
  archived: true,
};

test("a directory action sends only an explicitly chosen ID and confirms its unique handle across views", async () => {
  const fixture = setup();
  const { account } = fixture;
  account.readCardDirectory.mockResolvedValue({
    items: people,
    nextPage: null,
  });
  account.readPermalinkPost.mockResolvedValue(directoryPost);
  render(
    <>
      <Timeline fixture={fixture} post={directoryPost} />
      <Timeline fixture={fixture} post={directoryPost} />
    </>,
  );
  expect(account.readCardDirectory).not.toHaveBeenCalled();
  const [first, other] = screen.getAllByRole("button", { name: "Assign" });
  fireEvent.click(first);
  await screen.findByText("@orlova");
  const input = screen.getByRole("combobox");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(account.executeCardAction).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "A" } });
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  await screen.findByText("@anna");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(account.executeCardAction).toHaveBeenCalledWith(
    bot.id,
    "assign",
    people[1].id,
  );
  expect(other.textContent).toBe("Assign");
  await waitFor(() => expect(other.textContent).toBe("Assign: @orlova"));
  fireEvent.click(other);
  expect(
    (await screen.findByRole("option", { selected: true })).textContent,
  ).toContain("@orlova");
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
  expect(account.executeCardAction).toHaveBeenCalledTimes(1);
});

test("a team change closes the picker and cancels a late result", async () => {
  const fixture = setup();
  const { account } = fixture;
  let finish!: (page: unknown) => void;
  account.readCardDirectory.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const view = render(<Timeline fixture={fixture} post={directoryPost} />);
  fireEvent.click(screen.getByRole("button", { name: "Notify" }));
  await waitFor(() => expect(account.readCardDirectory).toHaveBeenCalledOnce());
  const [query, signal] = account.readCardDirectory.mock.calls[0];
  expect(query).toMatchObject({
    source: "channels",
    term: "",
    teamId: "t".repeat(26),
  });
  view.rerender(
    <Timeline fixture={fixture} post={directoryPost} teamId={"s".repeat(26)} />,
  );
  expect(signal.aborted).toBe(true);
  await act(async () => finish({ items: [room], nextPage: null }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(account.executeCardAction).not.toHaveBeenCalled();
});

test("offline and failed directory reads never dispatch and retry can choose a private archived channel", async () => {
  const fixture = setup();
  const { account } = fixture;
  account.readCardDirectory
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue({ items: [room], nextPage: null });
  account.readPermalinkPost.mockResolvedValue(directoryPost);
  const view = render(
    <Timeline fixture={fixture} post={directoryPost} online={false} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Notify" }));
  await screen.findByText("Offline.");
  expect(account.readCardDirectory).not.toHaveBeenCalled();
  view.rerender(<Timeline fixture={fixture} post={directoryPost} />);
  await screen.findByText("Could not load the list.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(account.executeCardAction).not.toHaveBeenCalled();
  const option = await screen.findByRole("option");
  expect(option.textContent).toMatch(/~staff.*Private.*Archived/);
  fireEvent.click(option);
  expect(account.executeCardAction).toHaveBeenCalledWith(
    bot.id,
    "notify",
    room.id,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /Notify/ }).textContent).toBe(
      "Notify: ~staff",
    ),
  );
});

test("the next page preserves the current ID across overlaps and ignores repeated scrolls", async () => {
  const fixture = setup();
  const { account } = fixture;
  let finish!: (page: unknown) => void;
  account.readCardDirectory
    .mockResolvedValueOnce({ items: people, nextPage: 1 })
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
  account.readPermalinkPost.mockResolvedValue(directoryPost);
  render(<Timeline fixture={fixture} post={directoryPost} />);
  fireEvent.click(screen.getByRole("button", { name: "Assign" }));
  await screen.findByText("@orlova");
  const input = screen.getByRole("combobox");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  const list = screen.getByRole("listbox");
  fireEvent.scroll(list);
  expect(account.readCardDirectory).toHaveBeenCalledTimes(2);
  expect(account.readCardDirectory.mock.calls[1][0]).toMatchObject({
    page: 1,
    term: "",
  });
  const last = { ...people[0], id: "z".repeat(26), username: "last" };
  await act(async () => finish({ items: [people[1], last], nextPage: null }));
  expect(screen.getAllByRole("option")).toHaveLength(3);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(account.executeCardAction).toHaveBeenCalledWith(
    bot.id,
    "assign",
    people[1].id,
  );
  await screen.findByRole("button", { name: /Assign.*@orlova/ });
});

test("replacing the connection closes a picker without copying its query or dispatching a choice", async () => {
  const fixture = setup(),
    replacement = setup();
  fixture.account.readCardDirectory.mockResolvedValue({
    items: people,
    nextPage: null,
  });
  const view = render(<Timeline fixture={fixture} post={directoryPost} />);
  fireEvent.click(screen.getByRole("button", { name: "Assign" }));
  await screen.findByText("@anna");
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "anna" } });
  view.rerender(<Timeline fixture={replacement} post={directoryPost} />);
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(replacement.account.readCardDirectory).not.toHaveBeenCalled();
  expect(replacement.account.executeCardAction).not.toHaveBeenCalled();
});

test("late pages cannot replace a filtered result, and a card edit retires that result", async () => {
  const fixture = setup();
  const { account } = fixture;
  let first!: (page: unknown) => void;
  account.readCardDirectory
    .mockReturnValueOnce(
      new Promise((resolve) => {
        first = resolve;
      }),
    )
    .mockResolvedValue({ items: [people[1]], nextPage: null });
  const view = render(<Timeline fixture={fixture} post={directoryPost} />);
  fireEvent.click(screen.getByRole("button", { name: "Assign" }));
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "ann" } });
  fireEvent.change(input, { target: { value: "ann orl" } });
  await screen.findByText("@orlova");
  expect(account.readCardDirectory).toHaveBeenCalledTimes(2);
  expect(account.readCardDirectory.mock.calls[0][1].aborted).toBe(true);
  expect(account.readCardDirectory.mock.calls[1][0].term).toBe("ann orl");
  await act(async () => first({ items: [people[0]], nextPage: 1 }));
  expect(screen.queryByText("@anna")).toBeNull();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  view.rerender(
    <Timeline
      fixture={fixture}
      post={{ ...directoryPost, updateAt: bot.updateAt + 1 }}
    />,
  );
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(account.executeCardAction).not.toHaveBeenCalled();
});

test("failed continuation retires prior choices and retry needs a fresh keyboard selection", async () => {
  const fixture = setup();
  const { account } = fixture;
  account.readCardDirectory
    .mockResolvedValueOnce({ items: people, nextPage: 1 })
    .mockRejectedValueOnce(new Error("lost access"))
    .mockResolvedValueOnce({ items: people, nextPage: null });
  render(<Timeline fixture={fixture} post={directoryPost} />);
  fireEvent.click(screen.getByRole("button", { name: "Assign" }));
  await screen.findByText("@orlova");
  const input = screen.getByRole("combobox");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  fireEvent.click(retry);
  await screen.findByText("@orlova");
  expect(account.readCardDirectory.mock.calls[2][0].page).toBe(0);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(account.executeCardAction).not.toHaveBeenCalled();
});

test("keyboard selection reveals the second namesake's handle above the software keyboard", async () => {
  vi.stubGlobal("innerWidth", 320);
  vi.stubGlobal("innerHeight", 160);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const fixture = setup();
  const { account } = fixture;
  account.readCardDirectory.mockResolvedValue({
    items: people,
    nextPage: null,
  });
  account.readPermalinkPost.mockResolvedValue(directoryPost);
  render(<Timeline fixture={fixture} post={directoryPost} />);
  fireEvent.click(screen.getByRole("button", { name: "Assign" }));
  const handle = await screen.findByText("@orlova");
  const input = screen.getByRole("combobox");
  const list = screen.getByRole("listbox");
  const body = list.parentElement;
  const [first, second] = screen.getAllByRole("option");
  if (!(body instanceof HTMLDivElement))
    throw Error("Missing scroll container");
  const rect = (top: number, height: number) =>
    new DOMRect(8, top, 304, height);
  const position = () => 124 - body.scrollTop - list.scrollTop;
  vi.spyOn(body, "getBoundingClientRect").mockImplementation(() =>
    rect(24, 112),
  );
  vi.spyOn(list, "getBoundingClientRect").mockImplementation(() =>
    rect(124 - body.scrollTop, 52),
  );
  vi.spyOn(first, "getBoundingClientRect").mockImplementation(() =>
    rect(position(), 52),
  );
  vi.spyOn(second, "getBoundingClientRect").mockImplementation(() =>
    rect(position() + 52, 52),
  );
  vi.spyOn(handle, "getBoundingClientRect").mockImplementation(() =>
    rect(position() + 80, 16),
  );
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input.getAttribute("aria-activedescendant")).toBe(second.id);
  list.scrollTop += 100;
  fireEvent.scroll(list);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(account.executeCardAction).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  // The keyboard command may precede the outer scroll event.
  body.scrollTop = 0;
  fireEvent.keyDown(input, { key: "Enter" });
  expect(account.executeCardAction).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(handle.getBoundingClientRect().top).toBeGreaterThanOrEqual(24);
  expect(handle.getBoundingClientRect().bottom).toBeLessThanOrEqual(136);
  if (process.env.TAURI_ENV_PLATFORM === "android") {
    fireEvent.keyDown(input, { key: "Tab" });
    const back = screen.getByRole("button", { name: "Back" });
    expect(document.activeElement).toBe(back);
    body.scrollTop = 0;
    fireEvent.keyDown(back, { key: "Tab" });
    expect(document.activeElement).toBe(input);
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(account.executeCardAction).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(handle.getBoundingClientRect().bottom).toBeLessThanOrEqual(136);
  }
  fireEvent.keyDown(input, { key: "Enter" });
  expect(account.executeCardAction).toHaveBeenCalledWith(
    bot.id,
    "assign",
    people[1].id,
  );
  await screen.findByRole("button", { name: /Assign.*@orlova/ });
});

test.each([false, true])(
  "Enter requires the full address with enlarged text (fixed rem sizes %s)",
  async (fixed) => {
    const fixture = setup();
    const { account } = fixture;
    const items = ["a", "b"].map((prefix) => ({
      ...room,
      id: prefix.repeat(26),
      name: prefix + "w".repeat(63),
    }));
    account.readCardDirectory.mockResolvedValue({ items, nextPage: null });
    account.readPermalinkPost.mockResolvedValue(directoryPost);
    render(<Timeline fixture={fixture} post={directoryPost} />);
    fireEvent.click(screen.getByRole("button", { name: "Notify" }));
    const handle = await screen.findByText(/~bw+/);
    const detail = handle.closest("small");
    if (!detail) throw Error("No channel details");
    const input = screen.getByRole("combobox");
    const list = screen.getByRole("listbox");
    const body = list.parentElement;
    if (!body) throw Error("No search viewport");
    const [, second] = screen.getAllByRole("option");
    vi.spyOn(body, "clientHeight", "get").mockReturnValue(193);
    vi.spyOn(body, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(8, 24, 304, 193),
    );
    // Same display name, different first letter. At 320 x 241 with 200%
    // text, the address fits but the trailing statuses need to scroll.
    const styles = readFileSync("src/controls/window-select.css", "utf8");
    const zoom = fixed
      ? ".window-select__option .window-select__lines small {font-size:24px!important}"
      : ":root {font-size:32px}";
    render(<style>{`${styles}\n${zoom}`}</style>);
    const text = getComputedStyle(detail);
    expect(Number.parseFloat(text.lineHeight)).toBeGreaterThan(
      Number.parseFloat(text.fontSize),
    );
    const layout = getComputedStyle(list);
    expect(layout.overscrollBehavior).toBe("auto");
    let clipped = true;
    const height = () =>
      clipped
        ? 93
        : Number.parseFloat(
            list.style.getPropertyValue("--directory-detail-height"),
          );
    vi.spyOn(list, "clientHeight", "get").mockImplementation(height);
    vi.spyOn(list, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(8, 217 - height(), 304, height()),
    );
    vi.spyOn(second, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(8, 14, 304, 272),
    );
    vi.spyOn(detail, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(72, 60, 232, 224),
    );
    vi.spyOn(handle, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(72, 60, 232, 156),
    );
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.scroll(list);
    expect(input.getAttribute("aria-activedescendant")).toBe(second.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(account.executeCardAction).not.toHaveBeenCalled();
    clipped = false;
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(account.executeCardAction).toHaveBeenCalledWith(
      bot.id,
      "notify",
      items[1].id,
    );
    await screen.findByRole("button", { name: /Notify.*~bw+/ });
  },
);

test("typing after revealing a wrapped channel address filters instead of submitting the old ID", async () => {
  const fixture = setup();
  const { account } = fixture;
  const items = ["a", "b"].map((prefix) => ({
    ...room,
    id: prefix.repeat(26),
    name: prefix + "w".repeat(63),
  }));
  account.readCardDirectory
    .mockResolvedValueOnce({ items, nextPage: null })
    .mockResolvedValue({ items: [], nextPage: null });
  render(<Timeline fixture={fixture} post={directoryPost} />);
  fireEvent.click(screen.getByRole("button", { name: "Notify" }));
  const detail = (await screen.findByText(/~bw+/)).closest("small");
  if (!detail) throw Error("No channel details");
  vi.spyOn(detail, "getBoundingClientRect").mockReturnValue(
    new DOMRect(72, 60, 232, 224),
  );
  const input = screen.getByRole("combobox");
  input.focus();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input.getAttribute("aria-activedescendant")).toBe(
    screen.getAllByRole("option")[1].id,
  );
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "infra" } });
  expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByText("No channels found.");
  expect(account.readCardDirectory.mock.calls[1][0].term).toBe("infra");
  expect(account.executeCardAction).not.toHaveBeenCalled();
});

test("scrolling through a fully overlapping page loads the next distinct account", async () => {
  const fixture = setup();
  const { account } = fixture;
  const last = { ...people[0], id: "z".repeat(26), username: "last" };
  account.readCardDirectory
    .mockResolvedValueOnce({ items: people, nextPage: 1 })
    .mockResolvedValueOnce({ items: people, nextPage: 2 })
    .mockResolvedValueOnce({ items: [last], nextPage: null });
  render(<Timeline fixture={fixture} post={directoryPost} />);
  fireEvent.click(screen.getByRole("button", { name: "Assign" }));
  await screen.findByText("@orlova");
  fireEvent.scroll(screen.getByRole("listbox"));
  await screen.findByText("@last");
  expect(account.readCardDirectory.mock.calls.map(([q]) => q.page)).toEqual([
    0, 1, 2,
  ]);
  expect(screen.getAllByRole("option")).toHaveLength(3);
  expect(account.executeCardAction).not.toHaveBeenCalled();
});

test("a server ignoring the page offset cannot start an unbounded directory read", async () => {
  const fixture = setup();
  const { account } = fixture;
  account.readCardDirectory.mockResolvedValue({ items: people, nextPage: 1 });
  render(<Timeline fixture={fixture} post={directoryPost} />);
  fireEvent.click(screen.getByRole("button", { name: "Assign" }));
  await screen.findByText("@orlova");
  fireEvent.scroll(screen.getByRole("listbox"));
  await screen.findByRole("button", { name: "Retry" });
  expect(account.readCardDirectory).toHaveBeenCalledTimes(3);
  expect(account.executeCardAction).not.toHaveBeenCalled();
});

test.each(["https://ci.example.org/log?a=1&amp;b=2", "/team/pl/log"])(
  "only opens a returned address on explicit activation after a read retry (%s)",
  async (gotoLocation) => {
    const fixture = setup();
    const { account } = fixture;
    const open = vi.fn();
    const serverUrl = "https://chat.example.test";
    const address = new URL(gotoLocation, serverUrl).href;
    account.executeCardAction.mockResolvedValue({
      kind: "accepted",
      gotoLocation,
    });
    account.readPermalinkPost.mockRejectedValueOnce(new Error("network"));
    render(
      <PublishedLinkNavigation value={{ serverUrl, open }}>
        <Timeline fixture={fixture} />
      </PublishedLinkNavigation>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
    const retry = await screen.findByRole("button", { name: "Check card" });
    expect(document.querySelector(".published-command-note a")).toBeNull();
    fireEvent.click(retry);
    const link = await screen.findByRole("link", { name: address });
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(open).toHaveBeenCalledWith(address, link);
    expect(account.executeCardAction).toHaveBeenCalledTimes(1);
  },
);
test.each([
  "//elsewhere.test",
  "mailto:test@example.org",
  "https://name@example.org",
  "https:/bad.test",
  "javascript:void(0)",
  "example.org",
  "https://ok.test/\\foo",
])("keeps an invalid command address inert (%s)", async (gotoLocation) => {
  const fixture = setup();
  fixture.account.executeCardAction.mockResolvedValue({
    kind: "accepted",
    gotoLocation,
  });
  render(
    <PublishedLinkNavigation
      value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
    >
      <Timeline fixture={fixture} />
    </PublishedLinkNavigation>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  await screen.findByText("The bot accepted the command.");
  expect(document.querySelector(".published-command-note a")).toBeNull();
});
test("an integration failure remains uncertain even after a successful read retry", async () => {
  const fixture = setup();
  const { account } = fixture;
  account.executeCardAction.mockResolvedValue({
    kind: "unconfirmed",
    integrationError: true,
  });
  account.readPermalinkPost.mockRejectedValueOnce(new Error("network"));
  render(<Timeline fixture={fixture} />);
  fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  fireEvent.click(await screen.findByRole("button", { name: "Check card" }));
  await screen.findByText(/Integration error.*Pressing again/);
  expect(account.executeCardAction).toHaveBeenCalledTimes(1);
  expect(account.readPermalinkPost).toHaveBeenCalledTimes(2);
});

test.each(["missing", "no cards", "aborted"])(
  "drops the result link when the source is %s",
  async (reason) => {
    const fixture = setup();
    const { account, owner, commands } = fixture;
    const open = vi.fn();
    account.executeCardAction.mockResolvedValue({
      kind: "accepted",
      gotoLocation: "https://ci.example.org/log",
    });
    account.readPermalinkPost.mockImplementation(async () => {
      if (reason === "aborted") owner.abort();
      return reason === "missing"
        ? null
        : reason === "no cards"
          ? { ...bot, cards: undefined }
          : bot;
    });
    render(
      <PublishedLinkNavigation
        value={{ serverUrl: "https://chat.example.test", open }}
      >
        <Timeline fixture={fixture} />
      </PublishedLinkNavigation>,
    );
    await act(async () => commands.send(bot, button.id, true));
    expect(account.readPermalinkPost).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".published-command-note a")).toBeNull();
    expect(open).not.toHaveBeenCalled();
  },
);

test("returning after the confirming read retains the result and its reading origin", async () => {
  const geometry = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 320, 480));
  onTestFinished(() => {
    geometry.mockRestore();
  });
  const fixture = setup();
  const open = vi.fn();
  const href = "https://chat.example.test/team/pl/" + "j".repeat(26);
  const source = () =>
    render(
      <PublishedLinkNavigation
        value={{ serverUrl: "https://chat.example.test", open }}
      >
        <Timeline fixture={fixture} />
      </PublishedLinkNavigation>,
    );
  fixture.account.executeCardAction.mockResolvedValue({
    kind: "accepted",
    gotoLocation: href,
  });
  let finish!: (post: LocalPost) => void;
  fixture.account.readPermalinkPost.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = source();
  fireEvent.click(screen.getByRole("button", { name: "Anna" }));
  await waitFor(() =>
    expect(fixture.account.readPermalinkPost).toHaveBeenCalledOnce(),
  );
  first.unmount();
  await act(async () => finish(bot));
  const second = source();
  const link = screen.getByRole<HTMLAnchorElement>("link", { name: href });
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect(open).toHaveBeenCalledWith(href, link);
  const origin = capturePublishedReadingOrigin(link, {
    teamId: "team",
    channelId: bot.channelId,
    threadRootId: null,
  });
  if (!origin) throw Error("Missing command result origin");
  second.unmount();
  source();
  const returned = screen.getByRole<HTMLAnchorElement>("link", { name: href });
  const row = returned.closest<HTMLElement>("[data-post-id]");
  if (!row) throw Error("Missing source");
  expect(publishedOriginLink(row, origin.link)).toEqual({ link: returned });
  expect(fixture.account.executeCardAction).toHaveBeenCalledOnce();
});

test.each(["save", "remove"] as const)(
  "drops the result link during another send after %s without cards",
  async (kind) => {
    const fixture = setup();
    const { account, commands, changes } = fixture;
    const post = {
      ...bot,
      cardRevision: { updateAt: bot.updateAt, dispatch: 1 },
    };
    account.executeCardAction.mockResolvedValueOnce({
      kind: "accepted",
      gotoLocation: "https://ci.example.org/log",
    });
    account.readPermalinkPost
      .mockResolvedValueOnce(post)
      .mockResolvedValueOnce(null);
    render(
      <PublishedLinkNavigation
        value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
      >
        <Timeline fixture={fixture} post={post} />
      </PublishedLinkNavigation>,
    );
    await act(async () => commands.send(post, button.id, true));
    const link = () => document.querySelector(".published-command-note a");
    expect(link()).toBeTruthy();
    let finish!: () => void;
    account.executeCardAction.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ kind: "accepted" });
        }),
    );
    let sending!: Promise<void>;
    act(() => {
      sending = commands.send(post, button.id, true);
    });
    expect(link()).toBeTruthy();
    act(() =>
      changes.notify(post.channelId, undefined, [
        kind === "remove"
          ? { kind, id: post.id, channelId: post.channelId }
          : {
              ...post,
              kind,
              cards: [],
              cardRevision: { updateAt: post.updateAt, dispatch: 2 },
            },
      ]),
    );
    expect(link()).toBeNull();
    await act(async () => {
      finish();
      await sending;
    });
    expect(link()).toBeNull();
  },
);

test.each(["body", "unavailable", "cutoff"] as const)(
  "drops the result link on committed %s access loss",
  async (kind) => {
    const fixture = setup();
    const { account, commands, changes } = fixture;
    account.executeCardAction.mockResolvedValueOnce({
      kind: "accepted",
      gotoLocation: "https://ci.example.org/log",
    });
    render(
      <PublishedLinkNavigation
        value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
      >
        <Timeline fixture={fixture} />
      </PublishedLinkNavigation>,
    );
    await act(async () => commands.send(bot, button.id, true));
    const link = () => document.querySelector(".published-command-note a");
    expect(link()).toBeTruthy();
    act(() =>
      changes.notifyAccess(bot.channelId, undefined, {
        kind: "body",
        postId: "other",
      }),
    );
    expect(link()).toBeTruthy();
    act(() =>
      changes.notifyAccess(
        bot.channelId,
        undefined,
        kind === "cutoff"
          ? { kind, time: bot.createAt }
          : { kind, postId: bot.id },
      ),
    );
    expect(link()).toBeNull();
  },
);

test.each(["body", "remove"] as const)(
  "drops the result link when a confirming snapshot arrives after %s",
  async (kind) => {
    const fixture = setup();
    const { account, commands, changes } = fixture;
    let finish!: (post: LocalPost) => void;
    account.executeCardAction.mockResolvedValueOnce({
      kind: "accepted",
      gotoLocation: "https://ci.example.org/log",
    });
    account.readPermalinkPost.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <PublishedLinkNavigation
        value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
      >
        <Timeline fixture={fixture} />
      </PublishedLinkNavigation>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
    await waitFor(() =>
      expect(account.readPermalinkPost).toHaveBeenCalledOnce(),
    );
    act(() => {
      if (kind === "body")
        changes.notifyAccess(bot.channelId, undefined, {
          kind,
          postId: bot.id,
        });
      else
        changes.notify(bot.channelId, undefined, [
          { kind, channelId: bot.channelId, id: bot.id },
        ]);
    });
    await act(async () => finish(bot));
    expect(document.querySelector(".published-command-note a")).toBeNull();
    expect(commands.blocked(bot)).toBe(true);
    expect(account.executeCardAction).toHaveBeenCalledOnce();
  },
);

test("an integration failure preserves both pending names and the side-effect warning", async () => {
  const fixture = setup();
  const other = { ...button, id: "other", name: "Nikita" };
  const post = { ...bot, cards: [{ fields: [], actions: [button, other] }] };
  fixture.account.readPermalinkPost.mockResolvedValue(post);
  fixture.account.executeCardAction
    .mockResolvedValueOnce({ kind: "unconfirmed" })
    .mockResolvedValueOnce({ kind: "unconfirmed", integrationError: true });
  render(<Timeline fixture={fixture} post={post} />);
  for (const id of [button.id, other.id])
    await act(async () => fixture.commands.send(post, id, true));
  const warning = screen.getByText(/Integration error/).textContent;
  expect(warning).toContain("Anna");
  expect(warning).toContain("Nikita");
  expect(warning).toContain("The bot may have run");
  expect(warning?.match(/Pressing again/g)).toHaveLength(1);
});

test("shows the returned address when a newer commit restores the source before verification", async () => {
  const fixture = setup();
  const { account, commands, changes } = fixture;
  let finish!: () => void;
  const version = (dispatch: number, cards = bot.cards) => ({
    ...bot,
    cards,
    cardRevision: { updateAt: bot.updateAt, dispatch },
  });
  account.executeCardAction.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            kind: "accepted",
            gotoLocation: "https://ci.example.org/log",
          });
      }),
  );
  account.readPermalinkPost.mockResolvedValue(version(3));
  const scene = (dispatch: number) => (
    <PublishedLinkNavigation
      value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
    >
      <Timeline fixture={fixture} post={version(dispatch)} />
    </PublishedLinkNavigation>
  );
  const view = render(scene(1));
  let sending!: Promise<void>;
  act(() => {
    sending = commands.send(version(1), button.id, true);
  });
  act(() => {
    for (const post of [version(2, []), version(3)])
      changes.notify(bot.channelId, undefined, [{ ...post, kind: "save" }]);
  });
  view.rerender(scene(3));
  await act(async () => {
    finish();
    await sending;
  });
  expect(document.querySelector(".published-command-note a")).toBeTruthy();
  expect(account.readPermalinkPost).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "keeps the returned address when a newer edit still has cards before snapshot delivery (empty snapshot %s)",
  async (empty) => {
    const fixture = setup();
    const { account, commands, changes } = fixture;
    let finish!: (post: LocalPost) => void;
    const version = (dispatch: number) => ({
      ...bot,
      cards: [{ title: String(dispatch), fields: [], actions: [button] }],
      cardRevision: { updateAt: bot.updateAt, dispatch },
    });
    account.executeCardAction.mockResolvedValueOnce({
      kind: "accepted",
      gotoLocation: "https://ci.example.org/log",
    });
    account.readPermalinkPost.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const show = (dispatch: number) => (
      <PublishedLinkNavigation
        value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
      >
        <Timeline fixture={fixture} post={version(dispatch)} />
      </PublishedLinkNavigation>
    );
    const view = render(show(1));
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
    await waitFor(() =>
      expect(account.readPermalinkPost).toHaveBeenCalledOnce(),
    );
    act(() =>
      changes.notify(bot.channelId, undefined, [
        { ...version(2), kind: "save" },
      ]),
    );
    view.rerender(show(2));
    await act(async () =>
      finish(empty ? { ...version(1), cards: [] } : version(1)),
    );
    expect(document.querySelector(".published-command-note a")).toBeTruthy();
    expect(commands.blocked(version(1))).toBe(true);
    expect(commands.blocked(version(2))).toBe(false);
  },
);

test.each(["accepted", "unconfirmed"] as const)(
  "a newer observation settles a late %s picker receipt against the visible card",
  async (kind) => {
    const fixture = setup();
    const { account, commands, changes } = fixture;
    let finish!: (post: LocalPost) => void;
    const first = {
      ...withStage(),
      cardRevision: { updateAt: bot.updateAt, dispatch: 1 },
    };
    const latest = {
      ...(kind === "accepted"
        ? withStage()
        : withStage({ ...stage, defaultOption: "dev" })),
      cardRevision: { updateAt: bot.updateAt, dispatch: 2 },
    };
    account.executeCardAction.mockResolvedValueOnce({ kind });
    account.readPermalinkPost.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const show = (post: LocalPost) => (
      <Timeline fixture={fixture} post={post} />
    );
    const view = render(show(first));
    fireEvent.click(screen.getByRole("button", { name: "Stage" }));
    fireEvent.click(screen.getByRole("option", { name: "Live" }));
    await waitFor(() =>
      expect(account.readPermalinkPost).toHaveBeenCalledOnce(),
    );
    act(() =>
      changes.notify(bot.channelId, undefined, [{ ...latest, kind: "save" }]),
    );
    view.rerender(show(latest));
    await act(async () => finish(first));
    if (kind === "accepted") {
      expect(commands.selection(latest, stage.id)).toBe(2);
      expect(screen.getByRole("button", { name: /Stage/ }).textContent).toBe(
        "Stage: Live",
      );
    } else {
      expect(screen.getByText(/The card changed/)).toBeTruthy();
      expect(commands.blocked(first)).toBe(true);
    }
  },
);

test.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  "drops the result after loss of access (pending %s, leave and return %s)",
  async (pending, leave) => {
    const fixture = setup();
    const { account, commands, changes } = fixture;
    const post = { ...bot, rootId: "r".repeat(26) };
    const href = "https://ci.example.org/log?a=1&b=2";
    account.executeCardAction.mockResolvedValueOnce({
      kind: "accepted",
      gotoLocation: href,
    });
    let finish!: () => void;
    account.readPermalinkPost.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(post);
        }),
    );
    render(
      <PublishedLinkNavigation
        value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
      >
        <Timeline fixture={fixture} post={post} />
      </PublishedLinkNavigation>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Anna" }));
    await waitFor(() =>
      expect(account.readPermalinkPost).toHaveBeenCalledOnce(),
    );
    if (!pending) {
      await act(async () => finish());
      expect(screen.getByRole("link", { name: href })).toBeTruthy();
    }
    if (leave)
      act(() => {
        changes.sourceChanged(post.channelId, { kind: "left" });
        changes.sourceChanged(post.channelId, { kind: "joined" });
      });
    else
      act(() =>
        changes.notify(post.channelId, undefined, [
          { kind: "remove", id: post.rootId, channelId: post.channelId },
        ]),
      );
    if (pending) await act(async () => finish());
    expect(screen.queryByRole("link", { name: href })).toBeNull();
    if (leave) expect(commands.state(post.id)).toBeUndefined();
    else expect(commands.blocked(post)).toBe(true);
  },
);

function personalFixture() {
  const fixture = setup();
  const store = privateMessages();
  const postId = "k".repeat(26);
  function deliver(
    change: "created" | "edited",
    cookie: string,
    layout?: "reverse" | "menu-only",
  ) {
    const attachments = [
      {
        actions: [
          { id: "deploy", type: "button", name: "Deploy", cookie },
          {
            id: "stage",
            type: "select",
            name: "Environment",
            options: stage.options,
            cookie: "option-" + cookie,
          },
        ],
      },
    ];
    const actions = attachments[0].actions;
    if (layout === "reverse") actions.reverse();
    if (layout === "menu-only") actions.shift();
    const commands = takePersonalActions(
      postId,
      attachments,
      fixture.account.executeCardAction,
    );
    act(() =>
      store.receive({
        kind: "personalPost",
        postId,
        channelId: bot.channelId,
        change,
        at: 1,
        rootId: null,
        userId: null,
        username: "CI",
        message: "",
        commands,
        attachments,
      }),
    );
    return commands;
  }
  render(
    <PrivateMessages value={store}>
      <PublishedLinkNavigation
        value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
      >
        <Timeline fixture={fixture} />
      </PublishedLinkNavigation>
    </PrivateMessages>,
  );
  const original = deliver("created", "opaque");
  return { account: fixture.account, store, postId, deliver, original };
}

test("a personal command sends once with no reread or resend after an uncertain answer", async () => {
  const { account, postId } = personalFixture();
  let finish!: () => void;
  account.executeCardAction.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ kind: "unconfirmed" });
      }),
  );
  const deploy = screen.getByRole("button", { name: "Deploy" });
  expect(document.body.innerHTML).not.toContain("opaque");
  fireEvent.click(deploy);
  fireEvent.click(deploy);
  expect(deploy.getAttribute("aria-busy")).toBe("true");
  expect(account.executeCardAction.mock.calls).toEqual([
    [postId, "deploy", undefined, "opaque"],
  ]);
  await act(async () => finish());
  expect(screen.getByText(/Pressing again will send/)).toBeTruthy();
  expect(screen.queryByText("Check card")).toBeNull();
  expect(account.readPermalinkPost).not.toHaveBeenCalled();
  expect(account.executeCardAction).toHaveBeenCalledOnce();
});

test("a personal menu belongs to the event version even when the visible options match", async () => {
  const { account, postId, deliver, original } = personalFixture();
  fireEvent.click(screen.getByRole("button", { name: "Environment" }));
  expect(screen.getByRole("option", { name: "Live" })).toBeTruthy();
  const replacement = deliver("edited", "fresh");
  expect(screen.queryByRole("listbox")).toBeNull();
  await original?.send(account, "deploy");
  expect(account.executeCardAction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Environment" }));
  fireEvent.click(screen.getByRole("option", { name: "Live" }));
  await screen.findByText(/The bot accepted/);
  expect(account.executeCardAction.mock.calls).toEqual([
    [postId, "stage", "live", "option-fresh"],
  ]);
  expect(account.readPermalinkPost).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss private response" }),
  );
  await replacement?.send(account, "deploy");
  expect(account.executeCardAction).toHaveBeenCalledOnce();
});

test("personal menu focus returns to its trigger after a same-time edit", () => {
  const { deliver } = personalFixture();
  const menu = screen.getByRole("button", { name: "Environment" });
  menu.focus();
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByRole("listbox"));
  deliver("edited", "fresh");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Environment" }),
  );
});

test("personal button focus follows the action across a reorder and falls back when removed", () => {
  const { deliver } = personalFixture();
  screen.getByRole("button", { name: "Deploy" }).focus();
  deliver("edited", "second", "reverse");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Deploy" }),
  );
  deliver("edited", "third", "menu-only");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Environment" }),
  );
});

test("personal button focus stays in the reply when an edit removes the result link", async () => {
  const { account, deliver } = personalFixture();
  const href = "https://ci.example.org/log";
  account.executeCardAction.mockResolvedValueOnce({
    kind: "accepted",
    triggerId: "t".repeat(26),
    gotoLocation: href,
  });
  fireEvent.click(screen.getByRole("button", { name: "Deploy" }));
  const result = await screen.findByRole("link", { name: href });
  result.focus();
  expect(document.activeElement).toBe(result);
  deliver("edited", "fresh");
  expect(result.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Deploy" }),
  );
  expect(account.executeCardAction).toHaveBeenCalledOnce();
});

test("a personal button cannot restore a previous result after access loss", async () => {
  const { account, store, original } = personalFixture();
  let finish!: () => void;
  account.executeCardAction.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            kind: "accepted",
            gotoLocation: "https://example.test/obsolete",
          });
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Deploy" }));
  act(() => store.discardPersonal(bot.channelId));
  await act(async () => finish());
  expect(screen.queryByText(/obsolete/)).toBeNull();
  await original?.send(account, "deploy");
  expect(account.executeCardAction).toHaveBeenCalledOnce();
  expect(account.readPermalinkPost).not.toHaveBeenCalled();
});
