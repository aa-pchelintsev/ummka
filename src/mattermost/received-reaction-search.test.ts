import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { accountSearch } from "./account-search.ts";
import { createChannelHistoryChanges } from "./channel-history-changes.ts";
import { receivedReactionSearch } from "./received-reaction-search.ts";

const userId = "a".repeat(26),
  peer = "p".repeat(26),
  team = "t".repeat(26),
  channel = "c".repeat(26),
  id = "r".repeat(26);
function setup() {
  const lifetime = new AbortController();
  const post = {
    id,
    user_id: userId,
    channel_id: channel,
    create_at: 1,
    update_at: 10,
    edit_at: 0,
    delete_at: 0,
    type: "",
    root_id: "",
    message: "Message",
    props: {},
    hashtags: "",
    is_pinned: false,
    has_reactions: true,
    metadata: {
      reactions: [
        {
          user_id: peer,
          channel_id: channel,
          post_id: id,
          emoji_name: "wave",
          create_at: 2,
          update_at: 9,
          delete_at: 0,
          remote_id: null,
        },
      ],
    },
  };
  const page = {
    order: [id, peer],
    posts: { [id]: post, [peer]: { ...post, id: peer, user_id: peer } },
    matches: null,
    first_inaccessible_post_time: 0,
  };
  const fetchApi = vi.fn(async () => Response.json(page));
  const search = accountSearch(
    new Configuration({ basePath: "https://example.test", fetchApi }),
    (read) => read(),
  );
  const source = {
    userId,
    sidebarChannels: vi.fn<() => ReadonlySet<string> | undefined>(
      () => undefined,
    ),
    profile: vi.fn(async () => ({ id: userId, username: "alice" })),
    archived: async () => false,
    search: vi.fn(search.readPostSearchPage),
    begin: vi.fn(async () => 12),
    store: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
  };
  const discovery = receivedReactionSearch(source, lifetime.signal);
  return {
    discovery,
    source,
    post,
    lifetime,
    refresh: discovery.refreshReceivedReactions,
  };
}

test("shares the first page by team, uses the current username and stores only confirmed own results", async () => {
  const { refresh, source } = setup();
  await Promise.all([refresh(team), refresh(team)]);
  await refresh(team);
  expect(source.search).toHaveBeenCalledTimes(1);
  expect(source.search).toHaveBeenCalledWith(
    expect.objectContaining({
      teamId: team,
      terms: "from:alice",
      page: 0,
      isOrSearch: false,
    }),
    expect.any(AbortSignal),
  );
  expect(source.begin.mock.invocationCallOrder[0]).toBeLessThan(
    source.search.mock.invocationCallOrder[0],
  );
  expect(source.store).toHaveBeenCalledWith(12, [
    expect.objectContaining({
      id,
      reactions: [expect.objectContaining({ userId: peer, updateAt: 9 })],
    }),
  ]);
  expect(source.cancel).not.toHaveBeenCalled();
  source.profile.mockResolvedValue({ id: userId, username: "updated" });
  await refresh("b".repeat(26));
  expect(source.search).toHaveBeenLastCalledWith(
    expect.objectContaining({ terms: "from:updated" }),
    expect.anything(),
  );
});
test("keeps an unknown snapshot partial, retries transport failures and stops on denied search", async () => {
  const { refresh, source, post } = setup();
  post.metadata.reactions = [];
  source.search.mockRejectedValueOnce(new Error("network"));
  await expect(refresh(team)).rejects.toThrow("network");
  expect(source.cancel).toHaveBeenCalledWith(12);
  await refresh(team);
  expect(source.store).toHaveBeenCalledWith(12, [
    expect.not.objectContaining({ reactions: expect.anything() }),
  ]);
  source.search.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  await expect(refresh("b".repeat(26))).resolves.toBe("disabled");
  expect(source.store).toHaveBeenCalledTimes(1);
});
test("a retired account cannot apply an in-flight response", async () => {
  const { refresh, source, lifetime } = setup();
  source.begin.mockImplementationOnce(async () => {
    lifetime.abort();
    return 5;
  });
  await expect(refresh(team)).rejects.toMatchObject({ name: "AbortError" });
  expect(source.cancel).toHaveBeenCalledWith(5);
  expect(source.store).not.toHaveBeenCalled();
});

test("team departures invalidate successful searches without evicting a newer flight", async () => {
  const { discovery, refresh, source } = setup();
  await refresh(team);
  discovery.retain(new Set([team]));
  await refresh(team);
  expect(source.search).toHaveBeenCalledOnce();
  discovery.retain(new Set());
  source.store.mockImplementationOnce(async () => {
    discovery.depart(team);
    await refresh(team);
    throw new Error("superseded");
  });
  await expect(refresh(team)).rejects.toThrow("superseded");
  await refresh(team);
  expect(source.search).toHaveBeenCalledTimes(3);
  discovery.depart(team);
  await refresh(team);
  expect(source.search).toHaveBeenCalledTimes(4);
});

test("a sidebar arriving in a second window invalidates an early empty search once", async () => {
  const { refresh, source } = setup();
  const first = createChannelHistoryChanges("early");
  const second = createChannelHistoryChanges("early");
  try {
    source.sidebarChannels.mockImplementation(() =>
      first.sidebarChannels(team),
    );
    await refresh(team);
    await second.sidebar(team, [{ id: channel }]);
    await refresh(team);
    await second.sidebar(team, [{ id: channel }]);
    await refresh(team);
    expect(source.search).toHaveBeenCalledTimes(2);
    await second.sidebar(team, [{ id: channel, deleteAt: 10 }]);
    await refresh(team);
    await second.sidebar(team, [{ id: channel, deleteAt: 0 }]);
    await refresh(team);
    expect(source.search).toHaveBeenCalledTimes(4);
    await second.sidebar(team, [{ id: channel, deleteAt: 11 }]);
    await second.sidebar(team, [{ id: channel, deleteAt: 0 }]);
    await refresh(team);
    expect(source.search).toHaveBeenCalledTimes(5);
    second.invalidateChannelEligibility(channel);
    await second.sidebar(team, [{ id: channel, deleteAt: 0 }]);
    await refresh(team);
    expect(source.search).toHaveBeenCalledTimes(6);
  } finally {
    first.close();
    second.close();
  }
});
