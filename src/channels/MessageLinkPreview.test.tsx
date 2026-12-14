import "./workspace-dom.test-utils.ts";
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
import { createWarmAuthorProfiles } from "../mattermost/account-profile-observations.ts";
import { createChannelHistoryChanges } from "../mattermost/channel-history-changes.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import {
  type Permalink,
  preparePermalinkQuotes,
} from "../mattermost/saved-permalink-quotes.ts";
import { MessageLinkPreview, PermalinkAccount } from "./MessageLinkPreview.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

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
          updateAt: post.updateAt,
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
) {
  const open = vi.fn();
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
        <ProfileCardSettings value={{ statusProfiles }}>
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
    expect(Boolean(screen.queryByText("Private release"))).toBe(hasSavedAuthor);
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
