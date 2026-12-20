import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { createWarmAuthorProfiles } from "../mattermost/account-profile-observations.ts";
import { createChannelHistoryChanges } from "../mattermost/channel-history-changes.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import {
  type Permalink,
  preparePermalinkQuotes,
} from "../mattermost/saved-permalink-quotes.ts";
import type { ServerPolicy } from "../mattermost/workspace-preferences.ts";
import { MessageLinkPreview, PermalinkAccount } from "./MessageLinkPreview.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { observePageMarkers } from "./workspace-dom.test-utils.ts";

afterEach(cleanup);

const post = { id: "p".repeat(26), channelId: "c".repeat(26), updateAt: 3 };
const page = "https://site.test/releases";

test("the Open Graph heading and its illustration open the same page", async () => {
  const open = vi.fn();
  render(
    <PublishedLinkNavigation value={{ serverUrl: "https://chat.test", open }}>
      <MessageLinkPreview
        post={post}
        language="en"
        card={{
          linkPreview: { kind: "opengraph", href: page },
          title: "New release",
          fields: [],
          image: { url: "https://site.test/logo" },
        }}
        images={{
          near: true,
          postKey: post.id,
          postId: post.id,
          scope: new AbortController().signal,
          read: async () => ({
            url: "/sample.png",
            originalDigest: "sample",
            image: new Image(),
            width: 32,
            height: 32,
            sourceWidth: 32,
            sourceHeight: 32,
            format: "image/png",
          }),
        }}
      />
    </PublishedLinkNavigation>,
  );
  const image = await screen.findByRole("img", { name: "New release" });
  fireEvent.click(screen.getByText("New release"));
  fireEvent.click(image);
  expect(open.mock.calls.map((args) => args[0])).toEqual([page, page]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

const reference = {
  kind: "permalink" as const,
  postId: "s".repeat(26),
  channelId: "c".repeat(26),
  team: "sever",
  channelType: "P",
  channelName: "releases",
};
const source: LocalPost = {
  ...post,
  id: reference.postId,
  userId: "u".repeat(26),
  rootId: null,
  createAt: 1,
  editAt: 0,
  type: "",
  message: "**Private release**",
  messageSource: null,
  hashtags: "",
  isPinned: false,
};

function renderQuote(
  connection: NonNullable<
    React.ContextType<typeof PermalinkAccount>
  >["connection"],
  statusProfiles?: ReturnType<typeof createWarmAuthorProfiles>,
  linkPreview: Permalink = reference,
  policy?: Partial<ServerPolicy>,
) {
  const open = vi.fn();
  const workspace = policy
    ? ({ policy: { server: { value: policy } } } as TeamWorkspace)
    : undefined;
  render(
    <PublishedLinkNavigation value={{ serverUrl: "https://chat.test", open }}>
      <PermalinkAccount
        value={{
          connection,
          online: true,
          nameFormat: "username",
          team: "sever",
        }}
      >
        <ProfileCardSettings value={{ statusProfiles, workspace }}>
          <MessageLinkPreview
            card={{ fields: [], linkPreview }}
            images={null}
            language="en"
            post={post}
          />
        </ProfileCardSettings>
      </PermalinkAccount>
    </PublishedLinkNavigation>,
  );
  return open;
}

test.each(["clear", "denial"])(
  "a permalink withdraws a status after a signed %s",
  async (outcome) => {
    const statusProfiles = createWarmAuthorProfiles();
    const saved = channelProfile({
      id: source.userId,
      username: "current-name",
      updateAt: 12,
    });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reconciled = false;
    let sourceChanged: Parameters<
      WorkspaceConnection["subscribeToChannelHistory"]
    >[3];
    const readConversationRecipient = vi.fn(async () => {
      const read = statusProfiles.begin([saved.id]);
      await hold;
      const denied = reconciled && outcome === "denial";
      const order = reconciled ? "3" : "2";
      const earlier = {
        ...saved,
        username: "earlier-name",
        updateAt: 11,
        nameObservation: order,
      };
      read.observeVisibility({
        [saved.id]: {
          grantedThrough: denied ? "2" : order,
          deniedThrough: denied ? "3" : "0",
        },
      });
      read.publish([saved.id], () => (denied ? undefined : earlier), "exact");
      read.publishStatuses(
        denied
          ? []
          : [
              {
                id: saved.id,
                customStatus: {
                  updateAt: reconciled ? 13 : 11,
                  status: reconciled
                    ? null
                    : { emoji: "eye", text: "On duty", expiresAt: null },
                },
              },
            ],
        BigInt(order),
      );
      read.stop();
      return denied ? null : earlier;
    });
    renderQuote(
      {
        readPermalinkPost: vi.fn().mockResolvedValue(source),
        readSavedProfiles: vi
          .fn()
          .mockResolvedValue({ profiles: { [saved.id]: saved } }),
        readConversationRecipient,
        subscribeToChannelHistory: (
          _channel,
          _change,
          _previews,
          onSourceChanged,
        ) => {
          sourceChanged = onSourceChanged;
          return () => {};
        },
      },
      statusProfiles,
    );
    const quote = await screen.findByRole("link", { name: /^current-name\b/u });
    expect(quote.querySelector(".custom-user-status-mark")).toBeNull();
    await waitFor(() =>
      expect(readConversationRecipient).toHaveBeenCalledOnce(),
    );
    release();
    await waitFor(() =>
      expect(
        quote
          .querySelector(".custom-user-status-mark")
          ?.getAttribute("data-tooltip"),
      ).toBe("On duty"),
    );
    expect(quote.getAttribute("data-published-link-label")).toBe(
      "current-name",
    );
    expect(screen.getByText("Private release")).toBeTruthy();
    reconciled = true;
    await act(async () => sourceChanged?.({ kind: "reconcile" }));
    expect(readConversationRecipient).toHaveBeenCalledTimes(2);
    expect(quote.getAttribute("data-published-link-label")).toBe(
      outcome === "denial" ? quote.getAttribute("href") : "current-name",
    );
    expect(quote.querySelector(".custom-user-status-mark")).toBeNull();
    expect(screen.getByText("Private release")).toBeTruthy();
  },
);

test.each([true, false])(
  "a permalink releases a failed profile response with saved author %s",
  async (hasSavedAuthor) => {
    const saved = channelProfile({
      id: source.userId,
      username: "vera",
      updateAt: 1,
    });
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }), {
      status: 503,
    });
    renderQuote(
      {
        readPermalinkPost: vi.fn().mockResolvedValue(source),
        readSavedProfiles: vi.fn().mockResolvedValue({
          profiles: hasSavedAuthor ? { [saved.id]: saved } : {},
        }),
        readConversationRecipient: vi
          .fn()
          .mockRejectedValue(new ResponseError(response, "Unavailable")),
        subscribeToChannelHistory: vi.fn(() => () => {}),
      },
      createWarmAuthorProfiles(),
    );
    await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(screen.getByText("Private release")).toBeTruthy();
  },
);

test.each([
  { title: "Integration release", text: "Secondary text" },
  { text: "**Integration release**" },
])("an integration-only quote includes its published excerpt", async (card) => {
  renderQuote({
    readPermalinkPost: vi.fn().mockResolvedValue({
      ...source,
      message: "",
      cards: [{ ...card, fields: [] }],
    }),
    readSavedProfiles: vi.fn().mockResolvedValue({ profiles: {} }),
    readConversationRecipient: vi.fn().mockResolvedValue(null),
    subscribeToChannelHistory: vi.fn(() => () => {}),
  });
  const excerpt = await screen.findByText("Integration release");
  expect(excerpt.closest("a")).toBeNull();
  expect(screen.queryByText("Secondary text")).toBeNull();
});

test("reprojecting the same permalink keeps its card mounted and does not issue another read", async () => {
  const account = {
    connection: {
      readPermalinkPost: vi.fn().mockResolvedValue(source),
      readSavedProfiles: vi.fn().mockResolvedValue({ profiles: {} }),
      readConversationRecipient: vi.fn().mockResolvedValue(null),
      subscribeToChannelHistory: vi.fn(() => () => {}),
    },
    online: true,
    nameFormat: "username" as const,
    team: "sever",
  };
  const nav = { serverUrl: "https://chat.test", open: vi.fn() };
  const row = () => (
    <PublishedLinkNavigation value={nav}>
      <PermalinkAccount value={account}>
        <MessageLinkPreview
          card={{ fields: [], linkPreview: { ...reference } }}
          images={null}
          language="en"
          post={post}
        />
      </PermalinkAccount>
    </PublishedLinkNavigation>
  );
  const view = render(row());
  const body = await screen.findByText("Private release");
  const calls = account.connection.readPermalinkPost.mock.calls.length;
  account.connection.readPermalinkPost.mockImplementation(
    () => new Promise(() => {}),
  );
  view.rerender(row());
  expect(screen.queryByText("Private release")).toBe(body);
  expect(account.connection.readPermalinkPost).toHaveBeenCalledTimes(calls);
  expect(account.connection.subscribeToChannelHistory).toHaveBeenCalledTimes(1);
});

test("a confirmed source denial removes the quote, including when a previous profile read finishes later", async () => {
  const read = vi.fn().mockResolvedValueOnce(source).mockResolvedValue(null);
  let onHistory: (() => void) | undefined;
  const connection = {
    readPermalinkPost: read,
    readSavedProfiles: vi
      .fn()
      .mockResolvedValue({ profiles: {}, usernames: {}, unavailable: [] }),
    readConversationRecipient: vi.fn(),
    subscribeToChannelHistory: (
      _channel: string,
      listener: Parameters<WorkspaceConnection["subscribeToChannelHistory"]>[1],
    ) => {
      onHistory = () => listener(undefined);
      return () => {
        onHistory = undefined;
      };
    },
  };
  let resolve!: (p: unknown) => void;
  connection.readConversationRecipient.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  renderQuote(connection);
  expect(await screen.findByText("Private release")).toBeTruthy();
  await act(async () => onHistory?.());
  await waitFor(() => expect(screen.queryByText("Private release")).toBeNull());
  await act(async () =>
    resolve(channelProfile({ id: source.userId, username: "bear" })),
  );
  expect(screen.queryByRole("link")).toBeNull();
});

test("a denial from the initiating signed read supersedes a concurrent cached projection", async () => {
  let finish!: (post: null) => void;
  let signal!: AbortSignal;
  let publish!: Parameters<WorkspaceConnection["subscribeToChannelHistory"]>[1];
  const connection = {
    readPermalinkPost: vi.fn(
      async (
        _channel: string,
        _post: string,
        online: boolean,
        owner: AbortSignal,
      ) => {
        if (!online) return source;
        signal = owner;
        return new Promise<null>((r) => {
          finish = r;
        });
      },
    ),
    readSavedProfiles: async () => ({
      profiles: {},
      usernames: {},
      unavailable: [],
    }),
    readConversationRecipient: async () => null,
    subscribeToChannelHistory: (_channel: string, listener: typeof publish) => {
      publish = listener;
      return () => {};
    },
  };
  renderQuote(connection);
  await act(async () => publish(undefined));
  expect(await screen.findByText("Private release")).toBeTruthy();
  await act(async () => {
    publish(signal, [], undefined, undefined, undefined, [
      { kind: "body", postId: reference.postId },
    ]);
    finish(null);
  });
  expect(screen.queryByText("Private release")).toBeNull();
});

test.each(["server deletion", "local deletion", "team roster"])(
  "a confirmed %s removes a mounted reply quote",
  async (via) => {
    let published!: Parameters<
      WorkspaceConnection["subscribeToChannelHistory"]
    >[1];
    const parent = "r".repeat(26);
    const read = vi.fn().mockResolvedValue({ ...source, rootId: parent });
    let changed!: NonNullable<
      Parameters<WorkspaceConnection["subscribeToChannelHistory"]>[3]
    >;
    renderQuote({
      readPermalinkPost: read,
      readSavedProfiles: vi
        .fn()
        .mockResolvedValue({ profiles: {}, usernames: {} }),
      readConversationRecipient: vi.fn().mockResolvedValue(null),
      subscribeToChannelHistory: (
        _channel,
        listener,
        _previews,
        sourceChanged,
      ) => {
        if (!sourceChanged) throw Error("Missing source invalidation");
        published = listener;
        changed = sourceChanged;
        return () => {};
      },
    });
    expect(await screen.findByText("Private release")).toBeTruthy();
    read.mockResolvedValue({
      ...source,
      rootId: parent,
      message: "Edited source",
    });
    await act(async () =>
      changed({ kind: "edited", postId: reference.postId }),
    );
    expect(await screen.findByText("Edited source")).toBeTruthy();
    expect(read.mock.lastCall?.[2]).toBe(true);
    await act(async () => {
      if (via === "local deletion")
        published(undefined, [
          { kind: "remove", id: parent, channelId: reference.channelId },
        ]);
      else if (via === "team roster")
        changed({ kind: "roster", teams: new Set() });
      else changed({ kind: "deleted", postId: parent });
    });
    expect(screen.queryByText("Edited source")).toBeNull();
  },
);

test("a root deletion before the first source response fences the captured reply", async () => {
  const parent = "r".repeat(26);
  let deliver!: (post: typeof source) => void;
  let changed!: NonNullable<
    Parameters<WorkspaceConnection["subscribeToChannelHistory"]>[3]
  >;
  const read = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
    )
    .mockResolvedValue(null);
  renderQuote({
    readPermalinkPost: read,
    readSavedProfiles: vi
      .fn()
      .mockResolvedValue({ profiles: {}, usernames: {} }),
    readConversationRecipient: vi.fn().mockResolvedValue(null),
    subscribeToChannelHistory: (
      _channel,
      _listener,
      _previews,
      invalidated,
    ) => {
      if (!invalidated) throw Error("Missing invalidation");
      changed = invalidated;
      return () => {};
    },
  });
  await act(async () => changed({ kind: "deleted", postId: parent }));
  await act(async () => deliver({ ...source, rootId: parent }));
  expect(read.mock.calls.filter((call) => call[2] === true)).toHaveLength(2);
  expect(screen.queryByText("Private release")).toBeNull();
});

test("the permalink header and an author's inline link have separate destinations", async () => {
  const open = renderQuote({
    readPermalinkPost: vi.fn().mockResolvedValue({
      ...source,
      message: "**Release** [notes](https://site.test/notes)",
    }),
    readSavedProfiles: vi.fn().mockResolvedValue({ profiles: {} }),
    readConversationRecipient: vi.fn().mockResolvedValue(null),
    subscribeToChannelHistory: vi.fn(() => () => {}),
  });
  const title = await screen.findByText("Release");
  expect(title.tagName).toBe("STRONG");
  expect(title.closest("a")).toBeNull();
  fireEvent.click(screen.getByText("notes"));
  expect(open.mock.calls[0][0]).toBe("https://site.test/notes");
  const header = document.querySelector(".quote-author");
  if (!header) throw Error("Missing quote header");
  fireEvent.click(header);
  expect(open.mock.calls[1][0]).toContain(reference.postId);
});

test.each([false, true])(
  "a prepared quote on first paint respects a later source departure (%s)",
  async (revoked) => {
    const parent = {
      ...source,
      id: post.id,
      cards: [{ fields: [], linkPreview: reference }],
    };
    const read = vi.fn().mockResolvedValue([source]);
    let permitted = true;
    const [prepared] = await preparePermalinkQuotes(
      [parent, parent],
      read,
      async () => () => undefined,
      () => ({ guard: () => () => permitted, finish() {} }),
    );
    expect(read).toHaveBeenCalledExactlyOnceWith([
      {
        channelId: reference.channelId,
        postId: source.id,
        sourceTeam: reference.team,
      },
    ]);
    expect(JSON.stringify(prepared)).toEqual(JSON.stringify(parent));
    permitted = !revoked;
    const connection = {
      readPermalinkPost: vi.fn(() => new Promise<LocalPost | null>(() => {})),
      subscribeToChannelHistory: vi.fn(() => () => {}),
      readSavedProfiles: vi.fn(),
      readConversationRecipient: vi.fn(),
    };
    const link = prepared.cards?.[0].linkPreview;
    if (link?.kind !== "permalink") throw Error("Missing prepared reference");
    renderQuote(connection, undefined, link);
    const card = screen.queryByText("Private release");
    expect(Boolean(card)).toBe(!revoked);
    expect(
      card?.closest(".message-link-card")?.hasAttribute("data-quote-enter"),
    ).not.toBe(true);
    if (!revoked)
      expect(connection.readPermalinkPost.mock.calls).toHaveLength(1);
  },
);

test.each(["elsewhere", "source", "root"])(
  "a prepared reply quote respects %s changes during profile loading",
  async (changed) => {
    const history = createChannelHistoryChanges();
    const rootId = "r".repeat(26);
    const target = { ...source, rootId };
    const [prepared] = await preparePermalinkQuotes(
      [
        {
          ...source,
          id: post.id,
          cards: [{ fields: [], linkPreview: reference }],
        },
      ],
      async () => [target],
      async () => {
        history.notify(reference.channelId, undefined, []);
        const id =
          changed === "elsewhere"
            ? "x".repeat(26)
            : changed === "root"
              ? rootId
              : source.id;
        history.notify(reference.channelId, undefined, [
          { kind: "remove", id, channelId: reference.channelId },
        ]);
        return () => undefined;
      },
      history.observeQuoteSource,
    );
    const ref = prepared.cards?.[0].linkPreview;
    if (ref?.kind !== "permalink") throw Error("Missing prepared reference");
    renderQuote(
      {
        readPermalinkPost: vi.fn(() => new Promise<LocalPost | null>(() => {})),
        subscribeToChannelHistory: vi.fn(() => () => {}),
        readSavedProfiles: vi.fn(),
        readConversationRecipient: vi.fn(),
      },
      undefined,
      ref,
    );
    expect(Boolean(screen.queryByText("Private release"))).toBe(
      changed === "elsewhere",
    );
    history.close();
  },
);

test.each(["source", "author"])(
  "a failed %s read opens the retained message without its previous quote",
  async (failed) => {
    const parent = {
      ...source,
      id: post.id,
      cards: [{ fields: [], linkPreview: reference }],
    };
    const read = vi.fn().mockResolvedValue([source]);
    const authors = vi.fn().mockResolvedValue(() => undefined);
    const observe = () => ({ guard: () => () => true, finish() {} });
    const retained = await preparePermalinkQuotes(
      [parent],
      read,
      authors,
      observe,
    );
    (failed === "author" ? authors : read).mockRejectedValueOnce(
      Error("SQLite read failed"),
    );
    const [opened] = await preparePermalinkQuotes(
      retained,
      read,
      authors,
      observe,
    );
    expect(opened.message).toBe(parent.message);
    const ref = opened.cards?.[0].linkPreview;
    if (ref?.kind !== "permalink") throw Error("Missing permalink");
    let confirm!: (post: LocalPost) => void;
    renderQuote(
      {
        readPermalinkPost: vi.fn((_channel, _post, remote) =>
          remote
            ? new Promise<LocalPost>((resolve) => {
                confirm = resolve;
              })
            : Promise.resolve(null),
        ),
        subscribeToChannelHistory: vi.fn(() => () => {}),
        readSavedProfiles: vi.fn().mockResolvedValue({ profiles: {} }),
        readConversationRecipient: vi.fn().mockResolvedValue(null),
      },
      undefined,
      ref,
    );
    expect(screen.queryByText("Private release")).toBeNull();
    await act(async () => confirm(source));
    await screen.findByText("Private release");
  },
);

async function preparedQuote(postToQuote = source) {
  const [prepared] = await preparePermalinkQuotes(
    [
      {
        ...source,
        id: post.id,
        cards: [{ fields: [], linkPreview: reference }],
      },
    ],
    async () => [postToQuote],
    async () => () => undefined,
    () => ({ guard: () => () => true, finish() {} }),
  );
  const ref = prepared.cards?.[0].linkPreview;
  if (ref?.kind !== "permalink") throw Error("Missing prepared reference");
  return ref;
}

function pendingQuote() {
  let resolve!: (post: LocalPost) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<LocalPost>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function quoteReader() {
  let notify!: Parameters<WorkspaceConnection["subscribeToChannelHistory"]>[1];
  let change!: NonNullable<
    Parameters<WorkspaceConnection["subscribeToChannelHistory"]>[3]
  >;
  const remote = vi
    .fn<() => Promise<LocalPost | null>>()
    .mockResolvedValue({ ...source, message: "Updated quote" });
  const local = vi
    .fn<() => Promise<LocalPost | null>>()
    .mockResolvedValue(null);
  const connection = {
    readPermalinkPost: vi.fn(
      (
        _channel: string,
        _post: string,
        online: boolean,
        _signal: AbortSignal,
      ) => (online ? remote() : local()),
    ),
    readSavedProfiles: vi
      .fn()
      .mockResolvedValue({ profiles: {}, usernames: {} }),
    readConversationRecipient: vi.fn().mockResolvedValue(null),
    subscribeToChannelHistory: (
      _channel: string,
      listener: typeof notify,
      _previews: unknown,
      events?: typeof change,
    ) => {
      notify = listener;
      if (events) change = events;
      return () => {};
    },
  };
  return {
    connection,
    remote,
    local,
    notify: (...args: Parameters<typeof notify>) => notify(...args),
    change: (event: Parameters<typeof change>[0]) => change(event),
  };
}

const webhook = {
  ...source,
  type: "slack_attachment",
  message: "",
  cards: [{ title: "Queue alert", fields: [] }],
  fromWebhook: true,
  webhookAuthor: { username: "alertmanager" },
};
const overrides = {
  allowPostUsernameOverride: true,
  allowPostIconOverride: true,
} as const;

test("the first saved quote uses the webhook even before its owner loads, then follows the source", async () => {
  const reader = quoteReader();
  const response = pendingQuote();
  reader.remote.mockReturnValue(response.promise);
  const owner = channelProfile({ id: source.userId, username: "vera" });
  reader.connection.readSavedProfiles.mockResolvedValue({
    profiles: { [owner.id]: owner },
  });
  const open = renderQuote(
    reader.connection,
    undefined,
    await preparedQuote(webhook),
    overrides,
  );
  const link = screen.getByRole("link", { name: /^alertmanager Bot /u });
  expect(screen.getByText("Queue alert")).toBeTruthy();
  expect(link.dataset.publishedLinkLabel).toBe("alertmanager");
  expect(link.querySelector(".quote-avatar svg")).toBeTruthy();
  expect(screen.getByText("Bot")).toBeTruthy();
  fireEvent.click(link);
  expect(open.mock.calls[0][0]).toContain(reference.postId);

  await act(async () => response.resolve({ ...source, fromWebhook: false }));
  expect(screen.getByText("vera")).toBeTruthy();
  expect(screen.queryByText("Bot")).toBeNull();
  expect(link.querySelector(".quote-avatar")?.textContent).toBe("V");
  expect(link.dataset.publishedLinkLabel).toBe("vera");
});

test.each([
  [overrides, undefined, "alertmanager", true],
  [{ allowPostIconOverride: true }, undefined, "vera", true],
  [{ allowPostUsernameOverride: true }, undefined, "alertmanager", false],
  [overrides, "always", "alertmanager", false],
  [
    overrides,
    "desktop",
    "alertmanager",
    process.env.TAURI_ENV_PLATFORM === "android",
  ],
  [{}, undefined, "vera", false],
] as const)(
  "a refreshed webhook quote respects its source and server policy (%#)",
  async (policy, userIcon, name, icon) => {
    const reader = quoteReader();
    const owner = {
      ...channelProfile({ id: source.userId, username: "vera" }),
      customStatus: {
        updateAt: 12,
        status: { emoji: "eye", text: "On duty", expiresAt: null },
      },
    };
    reader.remote.mockResolvedValue({
      ...webhook,
      webhookAuthor: { ...webhook.webhookAuthor, userIcon },
    });
    reader.connection.readSavedProfiles.mockResolvedValue({
      profiles: { [owner.id]: owner },
    });
    reader.connection.readConversationRecipient.mockResolvedValue(owner);
    renderQuote(
      reader.connection,
      createWarmAuthorProfiles(),
      reference,
      policy,
    );
    const link = await screen.findByRole("link", { name: /Bot/u });
    expect(link.dataset.publishedLinkLabel).toBe(name);
    expect(link.querySelector(".custom-user-status-mark")).toBeNull();
    expect(Boolean(link.querySelector(".quote-avatar svg"))).toBe(icon);
    expect(link.querySelector(".quote-avatar")?.textContent).toBe(
      icon ? "" : "V",
    );
    await act(async () => reader.change({ kind: "left" }));
    expect(screen.queryByRole("link")).toBeNull();
  },
);

async function tick(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

test.each(["prepared", "late", "missing"])(
  "a temporary failure preserves the %s quote and recovers without remounting",
  async (mode) => {
    vi.useFakeTimers();
    try {
      const reader = quoteReader();
      const cancel = vi.fn();
      reader.remote.mockRejectedValueOnce(
        new ResponseError(
          new Response(new ReadableStream({ cancel }), { status: 503 }),
          "Unavailable",
        ),
      );
      const pending = pendingQuote();
      if (mode === "late") reader.local.mockReturnValueOnce(pending.promise);
      renderQuote(
        reader.connection,
        undefined,
        mode === "prepared" ? await preparedQuote() : reference,
      );
      const initial = screen.queryByText("Private release");
      await tick();
      if (mode === "late") await act(async () => pending.resolve(source));
      if (mode === "prepared")
        expect(screen.queryByText("Private release")).toBe(initial);
      expect(Boolean(screen.queryByText("Private release"))).toBe(
        mode !== "missing",
      );
      expect(cancel).toHaveBeenCalledOnce();
      await tick(999);
      expect(reader.remote).toHaveBeenCalledOnce();
      await tick(1);
      expect(screen.getByText("Updated quote")).toBeTruthy();
      expect(reader.remote).toHaveBeenCalledTimes(2);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test.each([
  "left",
  "deleted",
  "root",
  "roster",
  "denied",
  "root access",
  "cutoff",
  "unmount",
])("a pending retry cannot restore a quote after %s", async (kind) => {
  vi.useFakeTimers();
  try {
    const reader = quoteReader();
    reader.remote.mockRejectedValueOnce("network");
    const rootId = "r".repeat(26);
    renderQuote(
      reader.connection,
      undefined,
      await preparedQuote({ ...source, rootId, createAt: source.createAt + 1 }),
    );
    await tick();
    expect(screen.getByText("Private release")).toBeTruthy();
    act(() => {
      if (kind === "unmount") cleanup();
      else if (kind === "roster")
        reader.change({ kind: "roster", teams: new Set() });
      else if (kind === "denied")
        reader.notify(undefined, [], undefined, undefined, undefined, [
          { kind: "body", postId: source.id },
        ]);
      else if (kind === "root access" || kind === "cutoff")
        reader.notify(undefined, [], undefined, undefined, undefined, [
          kind === "cutoff"
            ? { kind: "cutoff", rootId, time: source.createAt }
            : { kind: "unavailable", postId: rootId },
        ]);
      else if (kind === "left") reader.change({ kind: "left" });
      else
        reader.change({
          kind: "deleted",
          postId: kind === "root" ? rootId : source.id,
        });
    });
    expect(screen.queryByText("Private release")).toBeNull();
    await tick(60000);
    expect(reader.remote).toHaveBeenCalledOnce();
    expect(screen.queryByText("Updated quote")).toBeNull();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("a rate-limited quote waits across reconciliation and hides on a signed refusal", async () => {
  vi.useFakeTimers();
  try {
    const reader = quoteReader();
    reader.remote
      .mockRejectedValueOnce(
        new ResponseError(
          new Response(null, { status: 429, headers: { "Retry-After": "5" } }),
          "Busy",
        ),
      )
      .mockResolvedValueOnce(null);
    renderQuote(reader.connection, undefined, await preparedQuote());
    await tick();
    act(() => reader.change({ kind: "reconcile" }));
    await tick(4999);
    expect(reader.remote).toHaveBeenCalledOnce();
    expect(screen.getByText("Private release")).toBeTruthy();
    await tick(1);
    expect(screen.queryByText("Private release")).toBeNull();
    await tick(60000);
    expect(reader.remote).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test.each([401, 403, 404])(
  "a %s must not keep or retry a saved quote",
  async (status) => {
    vi.useFakeTimers();
    try {
      const reader = quoteReader();
      reader.remote.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status }), "Denied"),
      );
      renderQuote(reader.connection, undefined, await preparedQuote());
      await tick(60000);
      expect(screen.queryByText("Private release")).toBeNull();
      expect(reader.remote).toHaveBeenCalledOnce();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test("a local quote can finish during backoff and an in-flight retry cannot cross a departure", async () => {
  vi.useFakeTimers();
  try {
    const reader = quoteReader();
    const local = pendingQuote();
    const remote = pendingQuote();
    reader.local.mockReturnValueOnce(local.promise);
    reader.remote
      .mockRejectedValueOnce("network")
      .mockRejectedValueOnce("network")
      .mockReturnValueOnce(remote.promise);
    renderQuote(reader.connection);
    await tick(2999);
    expect(reader.remote).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(reader.remote).toHaveBeenCalledTimes(3);
    await act(async () => local.resolve(source));
    expect(screen.getByText("Private release")).toBeTruthy();
    const signal = reader.connection.readPermalinkPost.mock.calls.at(-1)?.[3];
    expect(signal?.aborted).toBe(false);
    act(() => reader.change({ kind: "left" }));
    expect(signal?.aborted).toBe(true);
    await act(async () => remote.resolve(source));
    expect(screen.queryByText("Private release")).toBeNull();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("a local commit during a failed quote check appears before retry", async () => {
  vi.useFakeTimers();
  try {
    const reader = quoteReader();
    const remote = pendingQuote();
    reader.remote.mockReturnValueOnce(remote.promise);
    reader.local.mockResolvedValueOnce(null).mockResolvedValueOnce(source);
    renderQuote(reader.connection);
    await tick();
    act(() => reader.notify());
    await act(async () => remote.reject("network"));
    expect(screen.getByText("Private release")).toBeTruthy();
    expect(reader.remote).toHaveBeenCalledOnce();
    await tick(1000);
    expect(screen.getByText("Updated quote")).toBeTruthy();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test.each(["deletion", "thread cutoff", "readable cutoff"])(
  "recheck saved access after %s without changing Retry-After",
  async (event) => {
    vi.useFakeTimers();
    try {
      const reader = quoteReader();
      const local = pendingQuote();
      const rootId = "r".repeat(26);
      const readable = {
        ...source,
        rootId,
        createAt: 300,
        message: "Still readable",
      };
      if (event !== "readable cutoff")
        reader.local.mockReturnValueOnce(local.promise);
      if (event !== "thread cutoff") reader.local.mockResolvedValue(readable);
      reader.remote.mockRejectedValueOnce(
        new ResponseError(
          new Response(null, { status: 429, headers: { "Retry-After": "5" } }),
          "Busy",
        ),
      );
      renderQuote(
        reader.connection,
        undefined,
        event === "readable cutoff" ? await preparedQuote(readable) : reference,
      );
      await tick(1000);
      const other = "z".repeat(26);
      act(() => {
        if (event === "deletion")
          reader.change({ kind: "deleted", postId: other });
        else
          reader.notify(undefined, [], undefined, undefined, undefined, [
            {
              kind: "cutoff",
              rootId: event === "readable cutoff" ? rootId : other,
              time: 100,
            },
          ]);
      });
      await act(async () => local.resolve(source));
      await tick(3999);
      expect(screen.queryByText("Private release")).toBeNull();
      if (event !== "thread cutoff")
        expect(screen.getByText("Still readable")).toBeTruthy();
      expect(reader.remote).toHaveBeenCalledOnce();
      await tick(1);
      expect(screen.getByText("Updated quote")).toBeTruthy();
      expect(reader.remote).toHaveBeenCalledTimes(2);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

function connectedQuote(reader: ReturnType<typeof quoteReader>) {
  const open = vi.fn();
  const view = (online: boolean) => (
    <PublishedLinkNavigation value={{ serverUrl: "https://chat.test", open }}>
      <PermalinkAccount
        value={{
          connection: reader.connection,
          online,
          nameFormat: "username",
          team: "sever",
        }}
      >
        <MessageLinkPreview
          card={{ fields: [], linkPreview: reference }}
          images={null}
          language="en"
          post={post}
        />
      </PermalinkAccount>
    </PublishedLinkNavigation>
  );
  return { ...render(view(true)), view };
}

test("a signed body can finish its saved profile read offline without an author request", async () => {
  vi.useFakeTimers();
  try {
    const reader = quoteReader();
    reader.remote.mockRejectedValueOnce("network");
    let finish!: () => void;
    reader.connection.readSavedProfiles.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ profiles: {}, usernames: {} });
      }),
    );
    const { view, rerender } = connectedQuote(reader);
    await tick(1000);
    expect(reader.connection.readSavedProfiles).toHaveBeenCalledOnce();
    rerender(view(false));
    await act(async () => finish());
    expect(screen.getByText("Updated quote")).toBeTruthy();
    expect(reader.connection.readConversationRecipient).not.toHaveBeenCalled();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("an unknown root refusal fences an earlier saved reply while the signed read is pending", async () => {
  const reader = quoteReader();
  const local = pendingQuote();
  const remote = pendingQuote();
  const rootId = "r".repeat(26);
  reader.remote.mockReturnValue(remote.promise);
  reader.local.mockReturnValueOnce(local.promise);
  renderQuote(reader.connection);
  act(() =>
    reader.notify(undefined, [], undefined, undefined, undefined, [
      { kind: "unavailable", postId: rootId },
    ]),
  );
  await act(async () => local.resolve({ ...source, rootId }));
  expect(screen.queryByText("Private release")).toBeNull();
  expect(reader.local).toHaveBeenCalledTimes(2);
});

test("reconnecting a mounted quote keeps its updated body and original Retry-After deadline", async () => {
  vi.useFakeTimers();
  try {
    const reader = quoteReader();
    reader.local.mockReturnValue(pendingQuote().promise);
    reader.remote.mockResolvedValueOnce(source);
    reader.remote.mockRejectedValueOnce(
      new ResponseError(
        new Response(null, { status: 429, headers: { "Retry-After": "5" } }),
        "Busy",
      ),
    );
    const { rerender, view } = connectedQuote(reader);
    await tick();
    expect(screen.getByText("Private release")).toBeTruthy();
    act(() => reader.change({ kind: "reconcile" }));
    await tick(1000);
    rerender(view(false));
    await tick(1000);
    expect(screen.getByText("Private release")).toBeTruthy();
    rerender(view(true));
    await tick(2999);
    expect(screen.getByText("Private release")).toBeTruthy();
    expect(reader.remote).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(screen.getByText("Updated quote")).toBeTruthy();
    expect(reader.remote).toHaveBeenCalledTimes(3);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test.each(["prepared", "missing"])(
  "an offscreen %s quote retries only when nearby again",
  async (mode) => {
    vi.useFakeTimers();
    try {
      const intersections = observePageMarkers();
      const reader = quoteReader();
      reader.remote.mockRejectedValueOnce("network");
      renderQuote(
        reader.connection,
        undefined,
        mode === "prepared" ? await preparedQuote() : reference,
      );
      await tick(1000);
      expect(reader.remote).toHaveBeenCalledOnce();
      expect(intersections.size).toBe(1);
      const [intersect] = intersections.values();
      act(() => intersect(false));
      await tick(30000);
      expect(reader.remote).toHaveBeenCalledOnce();
      act(() => intersect(true));
      await tick();
      expect(reader.remote).toHaveBeenCalledTimes(2);
      expect(intersections.size).toBe(0);
      expect(screen.getByText("Updated quote")).toBeTruthy();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test("leaving the source aborts a pending author lookup after the retry obtained its body", async () => {
  vi.useFakeTimers();
  try {
    const reader = quoteReader();
    reader.remote.mockRejectedValueOnce("network");
    reader.connection.readConversationRecipient.mockReturnValueOnce(
      new Promise(() => {}),
    );
    renderQuote(reader.connection);
    await tick(1000);
    expect(screen.getByText("Updated quote")).toBeTruthy();
    const signal = reader.connection.readConversationRecipient.mock
      .calls[0][1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    act(() => reader.change({ kind: "left" }));
    expect(signal.aborted).toBe(true);
    expect(screen.queryByText("Updated quote")).toBeNull();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test.each([true, false])(
  "a cutoff recheck respects connectivity at completion (offline: %s)",
  async (offline) => {
    vi.useFakeTimers();
    try {
      const reader = quoteReader();
      const rootId = "r".repeat(26);
      const reply = { ...source, rootId, createAt: 20 };
      const local = pendingQuote();
      const remote = pendingQuote();
      reader.remote
        .mockReturnValueOnce(pendingQuote().promise)
        .mockReturnValueOnce(remote.promise);
      reader.local
        .mockResolvedValueOnce(reply)
        .mockReturnValueOnce(local.promise);
      const { view, rerender } = connectedQuote(reader);
      await tick();
      expect(screen.getByText("Private release")).toBeTruthy();
      act(() =>
        reader.notify(undefined, [], undefined, undefined, undefined, [
          { kind: "cutoff", rootId, time: 1 },
        ]),
      );
      rerender(view(false));
      if (!offline) rerender(view(true));
      await act(async () => local.resolve(reply));
      expect(screen.getByText("Private release")).toBeTruthy();
      expect(reader.remote).toHaveBeenCalledTimes(offline ? 1 : 2);
      if (offline) rerender(view(true));
      await act(async () =>
        remote.resolve({ ...reply, message: "Updated quote" }),
      );
      expect(reader.remote).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Updated quote")).toBeTruthy();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test.each(["source", "root"])(
  "a deleted %s stays retired when the mounted quote reconnects",
  async (which) => {
    vi.useFakeTimers();
    try {
      const reader = quoteReader(),
        rootId = "r".repeat(26);
      reader.local.mockResolvedValue({ ...source, rootId });
      reader.remote.mockRejectedValue("network");
      const { view, rerender } = connectedQuote(reader);
      await tick();
      expect(screen.getByText("Private release")).toBeTruthy();
      act(() =>
        reader.change({
          kind: "deleted",
          postId: which === "root" ? rootId : source.id,
        }),
      );
      rerender(view(false));
      rerender(view(true));
      act(() => reader.change({ kind: "reconcile" }));
      act(() => reader.notify());
      await tick(3500);
      expect(reader.remote).toHaveBeenCalledOnce();
      expect(reader.local).toHaveBeenCalledOnce();
      expect(screen.queryByText("Private release")).toBeNull();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test("a departed channel stays quiet through reconnect until a confirmed join", async () => {
  vi.useFakeTimers();
  try {
    const reader = quoteReader();
    reader.local.mockResolvedValue(source);
    reader.remote.mockRejectedValueOnce("network");
    const { view, rerender } = connectedQuote(reader);
    await tick();
    act(() => reader.change({ kind: "left" }));
    rerender(view(false));
    rerender(view(true));
    act(() => reader.change({ kind: "reconcile" }));
    act(() => reader.notify());
    await tick(3500);
    expect(reader.remote).toHaveBeenCalledOnce();
    expect(reader.local).toHaveBeenCalledOnce();
    expect(screen.queryByText("Private release")).toBeNull();
    act(() => reader.change({ kind: "joined" }));
    await tick();
    expect(screen.getByText("Updated quote")).toBeTruthy();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("successive thread cutoffs retain the interrupted check until the latest saved read settles", async () => {
  const reader = quoteReader();
  const rootId = "r".repeat(26);
  const reply = { ...source, rootId, createAt: 20 };
  const first = pendingQuote(),
    second = pendingQuote();
  reader.local
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  reader.remote.mockReturnValueOnce(pendingQuote().promise);
  renderQuote(reader.connection, undefined, await preparedQuote(reply));
  for (const time of [1, 2])
    act(() =>
      reader.notify(undefined, [], undefined, undefined, undefined, [
        { kind: "cutoff", rootId, time },
      ]),
    );
  await act(async () => first.resolve(reply));
  expect(reader.remote).toHaveBeenCalledOnce();
  await act(async () => second.resolve(reply));
  expect(reader.remote).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Updated quote")).toBeTruthy();
});

test("a newer saved read still cancels a restricted quote retry after a cutoff", async () => {
  vi.useFakeTimers();
  try {
    const reader = quoteReader();
    const rootId = "r".repeat(26);
    const held = pendingQuote();
    reader.local.mockReturnValueOnce(held.promise);
    reader.remote.mockRejectedValueOnce(
      new ResponseError(
        new Response(null, { status: 429, headers: { "Retry-After": "5" } }),
        "Busy",
      ),
    );
    renderQuote(
      reader.connection,
      undefined,
      await preparedQuote({ ...source, rootId }),
    );
    await tick();
    act(() => {
      reader.notify(undefined, [], undefined, undefined, undefined, [
        { kind: "cutoff", rootId, time: 1 },
      ]);
      reader.notify(undefined, undefined, undefined, undefined, undefined, [
        { kind: "unavailable", postId: "x".repeat(26) },
      ]);
    });
    expect(reader.local).toHaveBeenCalledTimes(2);
    await act(async () => held.resolve({ ...source, rootId }));
    await tick(5000);
    expect(reader.remote).toHaveBeenCalledOnce();
    expect(screen.queryByText("Private release")).toBeNull();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test.each([true, false])(
  "a cutoff holds a due retry through the latest saved check (readable: %s)",
  async (readable) => {
    vi.useFakeTimers();
    try {
      const reader = quoteReader();
      const rootId = "r".repeat(26);
      const reply = { ...source, rootId };
      const held = pendingQuote();
      reader.local.mockReturnValueOnce(
        held.promise.then(() => (readable ? reply : null)),
      );
      reader.remote.mockRejectedValueOnce(
        new ResponseError(
          new Response(null, { status: 429, headers: { "Retry-After": "5" } }),
          "Busy",
        ),
      );
      renderQuote(reader.connection, undefined, await preparedQuote(reply));
      await tick(4999);
      act(() =>
        reader.notify(undefined, [], undefined, undefined, undefined, [
          { kind: "cutoff", rootId, time: 1 },
        ]),
      );
      await tick(1);
      act(() => reader.change({ kind: "reconcile" }));
      expect(reader.remote).toHaveBeenCalledOnce();
      await act(async () => held.resolve(reply));
      await tick(5000);
      expect(reader.remote).toHaveBeenCalledTimes(readable ? 2 : 1);
      expect(Boolean(screen.queryByText("Updated quote"))).toBe(readable);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test.each(["saved", "signed"])(
  "a failed %s profile lookup keeps an authorized body",
  async (kind) => {
    const reader = quoteReader();
    if (kind === "saved")
      reader.connection.readSavedProfiles.mockRejectedValueOnce(
        "history_storage_unavailable",
      );
    else
      reader.connection.readConversationRecipient.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 400 }), "Bad request"),
      );
    renderQuote(reader.connection, undefined, await preparedQuote());
    await act(async () => {});
    expect(screen.getByText("Updated quote")).toBeTruthy();
    expect(document.querySelector(".quote-author time")).toBeTruthy();
    act(() => reader.change({ kind: "left" }));
    expect(screen.queryByText("Updated quote")).toBeNull();
  },
);

test("a retry due during a saved access check rechecks visibility before dispatch", async () => {
  vi.useFakeTimers();
  try {
    const intersections = observePageMarkers();
    const reader = quoteReader();
    const held = pendingQuote();
    const rootId = "r".repeat(26);
    const reply = { ...source, rootId };
    reader.local.mockReturnValueOnce(held.promise);
    reader.remote.mockRejectedValueOnce("network");
    renderQuote(reader.connection, undefined, await preparedQuote(reply));
    await tick(999);
    act(() =>
      reader.notify(undefined, [], undefined, undefined, undefined, [
        { kind: "cutoff", rootId, time: 1 },
      ]),
    );
    await tick(1);
    const [visible] = intersections.values();
    act(() => visible(true));
    await act(async () => held.resolve(reply));
    await tick();
    expect(reader.remote).toHaveBeenCalledOnce();
    const [again] = intersections.values();
    act(() => again(false));
    await tick(30000);
    expect(reader.remote).toHaveBeenCalledOnce();
    act(() => again(true));
    await tick();
    expect(reader.remote).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Updated quote")).toBeTruthy();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});
