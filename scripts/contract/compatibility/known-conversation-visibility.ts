import assert from "node:assert/strict";
import {
  closeKnownConversation,
  readKnownConversationVisibility,
  reopenKnownConversation,
} from "../../../src/mattermost/known-conversation-visibility.ts";
import { loadTeamDirectory } from "../../../src/mattermost/navigation-data.ts";
import { projectTeamSidebar } from "../../../src/mattermost/team-sidebar.ts";
import { sidebarPreferences } from "../../../src/mattermost/workspace-preferences.ts";
import {
  ChannelsApi,
  Configuration,
  PostsApi,
  type Preference,
  PreferencesApi,
  ResponseError,
} from "../../../vendor/mattermost/index.js";

export async function checkKnownConversationVisibility(
  user: { config: Configuration; id: string },
  peer: { config: Configuration; id: string },
  teamId: string,
  directId: string,
  groupId: string,
  version: string,
) {
  const mine = new PreferencesApi(user.config);
  const theirs = new PreferencesApi(peer.config);
  const me = { userId: "me" };
  async function read(api: PreferencesApi) {
    const rows = await api.getPreferences(me);
    assert.ok(rows, "Seeded preferences should be present");
    return rows;
  }
  const hidden = (userId: string, peerId: string) => [
    { userId, category: "direct_channel_show", name: peerId, value: "false" },
    { userId, category: "group_channel_show", name: groupId, value: "false" },
    { userId, category: "channel_open_time", name: directId, value: "1" },
    { userId, category: "channel_open_time", name: groupId, value: "2" },
  ];
  const ownKeys = hidden(user.id, peer.id);
  const cases = [
    [directId, "direct_channel_show", peer.id],
    [groupId, "group_channel_show", groupId],
  ] as const;
  const address = (category: string, name: string) =>
    `${user.config.basePath}/api/v4/users/me/preferences/${category}/name/${name}`;
  const reads: { url: string; method?: string; body?: BodyInit | null }[] = [];
  const exactConfig = new Configuration({
    basePath: user.config.basePath,
    accessToken: user.config.accessToken,
    fetchApi: (target, init) => {
      reads.push({
        url: String(target),
        method: init?.method,
        body: init?.body,
      });
      return fetch(target, init);
    },
  });
  await mine.deletePreferences({ ...me, preference: ownKeys.slice(0, 2) });
  const sidebar = projectTeamSidebar(
    await loadTeamDirectory(user.config, user.id, teamId),
  );
  const readVisibility = (channelId: string) =>
    readKnownConversationVisibility(exactConfig, user.id, channelId, sidebar);
  function assertExactGet(category: string, name: string) {
    assert.deepEqual(reads.splice(0), [
      { url: address(category, name), method: "GET", body: undefined },
    ]);
  }
  const peerAtStart = await theirs.getPreferences(me);
  for (const [id, category, name] of cases) {
    const missing = await readVisibility(id).catch((error: unknown) => error);
    assert.ok(missing instanceof ResponseError);
    assert.equal(missing.response.status, 400);
    assert.equal(
      (await missing.response.json()).id,
      "app.preference.get.app_error",
    );
    assertExactGet(category, name);
  }
  assert.deepEqual(await theirs.getPreferences(me), peerAtStart);
  await mine.updatePreferences({ ...me, preference: ownKeys });
  await theirs.updatePreferences({
    ...me,
    preference: hidden(peer.id, user.id),
  });
  const before = await read(mine);
  const peerBefore = await read(theirs);
  const current = sidebarPreferences(user.id, before);
  assert.equal(current.directShown[peer.id], undefined);
  assert.equal(current.groupShown[groupId], undefined);
  const started = Date.now();
  for (const id of [directId, groupId]) {
    assert.equal(
      await reopenKnownConversation(user.config, user.id, id, sidebar, current),
      "confirmed",
    );
  }
  const after = await read(mine);
  for (const [category, name, value] of [
    ["direct_channel_show", peer.id, "true"],
    ["group_channel_show", groupId, "true"],
    ["channel_open_time", directId, null],
    ["channel_open_time", groupId, null],
  ] as const) {
    const rows = after.filter(
      (p) => p.category === category && p.name === name,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].userId, user.id);
    if (value !== null) assert.equal(rows[0].value, value);
    else {
      assert.match(rows[0].value ?? "", /^[1-9]\d+$/);
      assert.ok(
        Number(rows[0].value) >= started && Number(rows[0].value) <= Date.now(),
      );
    }
  }
  const preserved = (entries: Preference[]) =>
    new Set(
      entries
        .filter(
          (p) =>
            !ownKeys.some(
              (updated) =>
                updated.category === p.category && updated.name === p.name,
            ),
        )
        .map((p) => JSON.stringify(p)),
    );
  assert.deepEqual(preserved(after), preserved(before));
  assert.deepEqual(
    new Set((await read(theirs)).map((p) => JSON.stringify(p))),
    new Set(peerBefore.map((p) => JSON.stringify(p))),
  );
  for (const [id, category, name] of cases) {
    assert.equal(await readVisibility(id), "open");
    assertExactGet(category, name);
    const denied = await theirs
      .getPreferencesByCategoryByName({
        userId: user.id,
        category,
        preferenceName: name,
      })
      .catch((error: unknown) => error);
    assert.ok(denied instanceof ResponseError);
    assert.equal(denied.response.status, 403);
    assert.equal((await denied.response.json()).status_code, 403);
  }
  const saved = sidebarPreferences(user.id, after);
  for (const id of [directId, groupId])
    assert.equal(
      await reopenKnownConversation(user.config, user.id, id, sidebar, saved),
      "alreadyShown",
    );
  assert.deepEqual(
    new Set((await read(mine)).map((p) => JSON.stringify(p))),
    new Set(after.map((p) => JSON.stringify(p))),
  );
  console.log(
    `Mattermost ${version} verified private DM and group visibility with independent peer preferences.`,
  );

  const ownerChannels = new ChannelsApi(user.config);
  const ownerPosts = new PostsApi(user.config);
  const peerChannels = new ChannelsApi(peer.config);
  const peerPosts = new PostsApi(peer.config);
  const prefs = (rows: Preference[]) =>
    new Set(rows.map((row) => JSON.stringify(row)));

  async function sidebarState() {
    const sidebar = await ownerChannels.getSidebarCategoriesForTeamForUser({
      ...me,
      teamId,
    });
    // Both servers append uncategorized DMs ordered by DisplayName alone.
    // Blank names tie. Compare membership for the recent list and retain
    // exact order for manual categories and the categories themselves.
    return {
      ...sidebar,
      categories: sidebar.categories?.map((row) =>
        row.type === "direct_messages" && row.sorting === "recent"
          ? { ...row, channelIds: row.channelIds?.slice().sort() }
          : row,
      ),
    };
  }

  const peerKeys = hidden(peer.id, user.id);
  await theirs.updatePreferences({
    ...me,
    preference: peerKeys.slice(0, 2).map((row) => ({ ...row, value: "true" })),
  });
  const peerVisible = await read(theirs);
  try {
    let current = after;
    for (const [channelId, category, name] of cases) {
      const message = await ownerPosts.createPost({
        createPostRequest: {
          channelId,
          message: "Keep the hidden conversation's post",
        },
      });
      assert.ok(message.id);
      const member = { channelId, userId: "me" };
      const [ownMember, peerMember, categories] = await Promise.all([
        ownerChannels.getChannelMember(member),
        peerChannels.getChannelMember(member),
        sidebarState(),
      ]);
      assert.equal(ownMember.userId, user.id);
      assert.equal(peerMember.userId, peer.id);
      const old = current.find(
        (row) => row.category === category && row.name === name,
      );
      assert.equal(old?.value, "true");

      assert.equal(
        await closeKnownConversation(user.config, user.id, channelId, sidebar),
        "confirmed",
      );
      assert.equal(await readVisibility(channelId), "closed");
      assertExactGet(category, name);
      const closed = await read(mine);
      assert.deepEqual(
        prefs(closed),
        prefs(
          current.map((row) =>
            row === old ? { ...row, value: "false" } : row,
          ),
        ),
      );
      assert.deepEqual(prefs(await read(theirs)), prefs(peerVisible));
      assert.deepEqual(await sidebarState(), categories);
      assert.deepEqual(await ownerChannels.getChannelMember(member), ownMember);
      assert.deepEqual(await peerChannels.getChannelMember(member), peerMember);
      assert.equal(
        (await ownerPosts.getPost({ postId: message.id })).message,
        message.message,
      );
      assert.equal(
        (await peerPosts.getPost({ postId: message.id })).message,
        message.message,
      );

      assert.equal(
        await reopenKnownConversation(
          user.config,
          user.id,
          channelId,
          sidebar,
          sidebarPreferences(user.id, closed),
        ),
        "confirmed",
      );
      assert.equal(await readVisibility(channelId), "open");
      assertExactGet(category, name);
      current = await read(mine);
      assert.equal(
        current.find((row) => row.category === category && row.name === name)
          ?.value,
        "true",
      );
      assert.deepEqual(prefs(await read(theirs)), prefs(peerVisible));
    }
  } finally {
    await theirs.updatePreferences({ ...me, preference: peerKeys.slice(0, 2) });
  }
  console.log(
    `Mattermost ${version} verified that closing both DM and group changed only one owner key, kept timestamps, categories, both memberships and post access, left the other user's visible preferences intact, and reopened normally. One exact GET per D/G lookup distinguished HTTP 400 from confirmed false and true, and reading a different user's preference returned 403.`,
  );
}
