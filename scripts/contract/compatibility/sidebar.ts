import assert from "node:assert/strict";
import { openingChannel } from "../../../src/channels/channel-destination.ts";
import { workspaceProfileQuery } from "../../../src/channels/workspace-data.ts";
import { accountSidebarCategories } from "../../../src/mattermost/account-sidebar-categories.ts";
import { indexChannelProfiles } from "../../../src/mattermost/channel-profiles.ts";
import { prepareKnownConversationSearch } from "../../../src/mattermost/known-conversation-search.ts";
import {
  loadAccountDirectory,
  loadTeamDirectory,
} from "../../../src/mattermost/navigation-data.ts";
import { visibleSidebar } from "../../../src/mattermost/sidebar-rows.ts";
import { projectTeamSidebar } from "../../../src/mattermost/team-sidebar.ts";
import { loadVisibleProfiles } from "../../../src/mattermost/visible-profiles.ts";
import {
  effectiveWorkspacePreferences,
  sidebarPreferences,
  visibleConversationLimit,
  workspacePreferences,
} from "../../../src/mattermost/workspace-preferences.ts";
import { loadWorkspaceServerPolicy } from "../../../src/mattermost/workspace-server.ts";
import {
  ChannelsApi,
  Configuration,
  PreferencesApi,
  PreferenceToJSON,
  ResponseError,
  SystemApi,
} from "../../../vendor/mattermost/index.js";

export async function checkSidebarReads(
  base: string,
  token: string,
  observerToken: string,
  userId: string,
  otherUserId: string,
  teamId: string,
  channelId: string,
  directIdToRead: string,
  privateChannelId: string,
) {
  const config = new Configuration({ basePath: base, accessToken: token });
  const channels = new ChannelsApi(config);
  const response = await channels.getChannelsForTeamForUserRaw({
    userId,
    teamId,
  });
  const raw: {
    id: string;
    shared: boolean | null;
    group_constrained: boolean | null;
  }[] = await response.raw.clone().json();
  const decoded = await response.value();
  for (const id of [channelId, directIdToRead, privateChannelId]) {
    const wire = raw.find((channel) => channel.id === id);
    const typed = decoded.find((channel) => channel.id === id);
    assert.ok(wire && typed);
    assert.ok(Object.hasOwn(wire, "group_constrained"));
    assert.equal(wire.group_constrained, null);
    if (id === privateChannelId) assert.equal(typed.type, "P");
    assert.equal(typed.groupConstrained, wire.group_constrained);
    assert.ok(Object.hasOwn(wire, "shared"));
    assert.ok(wire.shared === false || wire.shared === null);
    assert.equal(typed.shared ?? null, wire.shared);
  }
  const preferences = new PreferencesApi(config);
  const scope = { userId: "me", teamId };
  const initial = await channels.getSidebarCategoriesForTeamForUser(scope);
  const favoritesId = `favorites_${userId}_${teamId}`;
  const channelsId = `channels_${userId}_${teamId}`;
  const directId = `direct_messages_${userId}_${teamId}`;
  assert.deepEqual(initial.order, [favoritesId, channelsId, directId]);
  assert.ok(initial.categories);
  assert.ok(
    initial.categories
      ?.find((c) => c.id === channelsId)
      ?.channelIds?.includes(channelId),
  );
  const favorites = initial.categories.find((c) => c.id === favoritesId);
  assert.equal(favorites?.sortOrder, 0);
  assert.equal(favorites?.sorting, "");
  assert.equal(favorites?.muted, false);
  assert.equal(favorites?.collapsed, false);
  assert.equal(
    initial.categories.find((c) => c.id === directId)?.sorting,
    "recent",
  );

  async function fixture(method: "POST" | "PUT", path: string, body: unknown) {
    const response = await fetch(`${base}/api/v4/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    assert.ok(
      response.ok,
      `Prepare sidebar fixture: ${method} ${path}, HTTP ${response.status}`,
    );
    return response.json();
  }
  // Both compatibility servers return JSON null after deleting the last preference.
  const before = await loadAccountDirectory(config, userId);
  assert.ok(
    before.preferences.length > 0 &&
      before.teams.some(({ team }) => team.id === teamId),
  );
  const existing = before.preferences.map(PreferenceToJSON);
  await fixture("POST", "users/me/preferences/delete", existing);
  try {
    const empty = await preferences.getPreferencesRaw({ userId: "me" });
    assert.equal(await empty.raw.clone().json(), null);
    assert.equal(await empty.value(), null);
    const directory = await loadAccountDirectory(config, userId);
    assert.deepEqual(directory, {
      teams: before.teams,
      preferences: [],
      formattingBarHidden: { post: false, comment: false, edit: false },
      emojiTone: "default",
      recentSchedule: null,
    });
  } finally {
    await fixture("PUT", "users/me/preferences", existing);
  }
  const restored = await loadAccountDirectory(config, userId);
  assert.deepEqual(
    new Set(restored.preferences.map((p) => JSON.stringify(p))),
    new Set(before.preferences.map((p) => JSON.stringify(p))),
  );
  const observer = new ChannelsApi(
    new Configuration({ basePath: base, accessToken: observerToken }),
  );
  const observerBefore =
    await observer.getSidebarCategoriesForTeamForUser(scope);
  const custom = await channels.createSidebarCategoryForTeamForUser({
    ...scope,
    sidebarCategoryWithChannels: {
      userId,
      teamId,
      displayName: "Initial rooms",
      type: "custom",
      sorting: "alpha",
      muted: true,
      channelIds: [channelId],
    },
  });
  assert.ok(custom.id);
  assert.match(custom.id, /^[a-z0-9]{26}$/);
  assert.deepEqual(custom.channelIds, [channelId]);
  const collapsed = await channels.updateSidebarCategoryForTeamForUser({
    ...scope,
    categoryId: custom.id,
    sidebarCategoryWithChannels: {
      ...custom,
      displayName: "Project rooms",
      collapsed: true,
    },
  });
  assert.equal(collapsed.id, custom.id);
  assert.equal(collapsed.collapsed, true);
  assert.equal(collapsed.displayName, "Project rooms");
  assert.deepEqual(collapsed.channelIds, [channelId]);
  const order = [directId, custom.id, favoritesId, channelsId];
  assert.deepEqual(
    await channels.updateSidebarCategoryOrderForTeamForUser({
      ...scope,
      requestBody: order,
    }),
    order,
  );
  const updated = await channels.getSidebarCategoriesForTeamForUser({
    userId,
    teamId,
  });
  assert.deepEqual(updated.order, order);
  await fixture("POST", "channels/members/me/view", {
    channel_id: directIdToRead,
    collapsed_threads_supported: true,
  });
  const directory = await loadTeamDirectory(config, userId, teamId);
  assert.deepEqual(
    directory.categories.map((category) => category.id),
    order,
  );
  assert.deepEqual(directory.categories[1]?.channelIds, [channelId]);
  assert.deepEqual(
    projectTeamSidebar(directory).categories.find((c) => c.id === custom.id),
    {
      id: custom.id,
      kind: "custom",
      displayName: "Project rooms",
      sorting: "alpha",
      collapsed: true,
      muted: true,
      channelIds: [channelId],
    },
  );
  const row = directory.channels.find((row) => row.channel.id === channelId);
  assert.ok(
    row &&
      row.membership.userId === userId &&
      row.channel.lastRootPostAt &&
      row.membership.mentionCountRoot === 0,
  );
  assert.deepEqual(
    updated.categories?.find((c) => c.id === custom.id),
    {
      id: custom.id,
      userId,
      teamId,
      type: "custom",
      displayName: "Project rooms",
      channelIds: [channelId],
      muted: true,
      collapsed: true,
      sorting: "alpha",
      sortOrder: 10,
    },
  );
  const remaining = updated.categories?.find((c) => c.id === channelsId);
  assert.ok(remaining && !remaining.channelIds?.includes(channelId));

  await fixture("PUT", "users/me/preferences", [
    {
      user_id: userId,
      category: "direct_channel_show",
      name: otherUserId,
      value: "false",
    },
  ]);
  await fixture("PUT", "users/me/preferences", [
    {
      user_id: userId,
      category: "sidebar_settings",
      name: "limit_visible_dms_gms",
      value: "15",
    },
    {
      user_id: userId,
      category: "channel_open_time",
      name: "old-channel-key",
      value: "602",
    },
    {
      user_id: userId,
      category: "channel_approximate_view_time",
      name: "old-view-key",
      value: "unrelated",
    },
    {
      user_id: userId,
      category: "channel_open_time",
      name: channelId,
      value: "310",
    },
    {
      user_id: userId,
      category: "channel_approximate_view_time",
      name: channelId,
      value: "280",
    },
    {
      user_id: userId,
      category: "display_settings",
      name: "name_format",
      value: "nickname_full_name",
    },
    {
      user_id: userId,
      category: "advanced_settings",
      name: "send_on_ctrl_enter",
      value: "true",
    },
    {
      user_id: userId,
      category: "advanced_settings",
      name: "code_block_ctrl_enter",
      value: "false",
    },
  ]);
  const saved = await preferences.getPreferences({ userId: "me" });
  assert.ok(saved);
  assert.ok(
    saved.some(
      (p) => p.category === "channel_open_time" && p.name === "old-channel-key",
    ),
  );
  assert.ok(
    saved.some(
      (p) =>
        p.category === "channel_approximate_view_time" &&
        p.name === "old-view-key",
    ),
  );
  const joined = await loadAccountDirectory(config, userId);
  assert.ok(joined.teams.some(({ team }) => team.id === teamId));
  const system = new SystemApi(config);
  const [settings, license] = await Promise.all([
    system.getClientConfigRaw({ format: "old" }).then((r) => r.raw.json()),
    system.getClientLicenseRaw({ format: "old" }).then((r) => r.raw.json()),
  ]);
  assert.equal(typeof settings.CollapsedThreads, "string");
  const policy = workspacePreferences(userId, saved, settings, license);
  const serverPolicy = await loadWorkspaceServerPolicy(config);
  assert.deepEqual(serverPolicy.mentions, {
    confirmNotifications: true,
    maxNotificationsPerChannel: "1000",
    customGroups: false,
    ldapGroups: false,
  });
  const anonymousPolicy = await loadWorkspaceServerPolicy(
    new Configuration({ basePath: base }),
  );
  assert.equal(anonymousPolicy.mentions, undefined);
  const received = sidebarPreferences(userId, saved);
  assert.deepEqual(
    effectiveWorkspacePreferences(received, serverPolicy),
    policy,
  );
  const storedChannel = projectTeamSidebar(directory).channels.find(
    (c) => c.id === channelId,
  );
  assert.equal(storedChannel?.shared, false);
  assert.ok(storedChannel?.createAt && storedChannel.createAt > 0);
  assert.equal(policy.directShown[otherUserId], undefined);
  assert.equal(policy.viewTimes[channelId], 310);
  assert.equal(Object.hasOwn(policy.viewTimes, "old-channel-key"), false);
  assert.equal(Object.hasOwn(policy.viewTimes, "old-view-key"), false);
  assert.deepEqual(policy.composerKeys, {
    sendOnCtrlEnter: true,
    codeBlockOnCtrlEnter: false,
  });
  assert.equal(policy.nameFormat, "nickname_full_name");
  assert.equal(visibleConversationLimit(policy, false), 15);
  assert.equal(visibleConversationLimit(policy, true), 15);
  assert.deepEqual(
    saved.find(
      (p) => p.category === "direct_channel_show" && p.name === otherUserId,
    ),
    {
      userId,
      category: "direct_channel_show",
      name: otherUserId,
      value: "false",
    },
  );
  const selectedSnapshot = {
    data: projectTeamSidebar(directory),
    selectedChannel: channelId,
  };
  assert.equal(openingChannel(selectedSnapshot, "en")?.id, channelId);
  assert.ok(
    selectedSnapshot.data.channels.some(
      (c) => c.id === directIdToRead && c.kind === "D",
    ),
  );
  const profiles = workspaceProfileQuery(
    userId,
    selectedSnapshot,
    policy,
    null,
  );
  assert.ok(profiles.ids.includes(userId));
  assert.ok(!profiles.ids.includes(otherUserId));
  const peers = await loadVisibleProfiles(config, {
    ids: [otherUserId],
    usernames: [],
  });
  assert.equal(peers[0]?.id, otherUserId);
  const switchTo = prepareKnownConversationSearch(
    selectedSnapshot,
    {
      userId,
      preferences: policy,
      profiles: indexChannelProfiles(peers),
      locale: "en",
    },
    [],
  );
  assert.equal(switchTo("")[0]?.id, channelId);
  assert.ok(
    switchTo(`~${row.channel.name}`).some((match) => match.id === channelId),
  );
  assert.ok(
    switchTo(`@${peers[0].username}`).some(
      (match) => match.id === directIdToRead,
    ),
  );
  await fixture("PUT", "users/me/preferences", [
    {
      user_id: userId,
      category: "direct_channel_show",
      name: otherUserId,
      value: "true",
    },
  ]);
  const updatedPreferences = await preferences.getPreferences({ userId: "me" });
  assert.ok(updatedPreferences);
  const visible = workspacePreferences(
    userId,
    updatedPreferences,
    settings,
    license,
  );
  assert.ok(
    workspaceProfileQuery(userId, selectedSnapshot, visible, null).ids.includes(
      otherUserId,
    ),
  );
  const sections = visibleSidebar(selectedSnapshot, {
    preferences: policy,
    userId,
    profiles: indexChannelProfiles([]),
    locale: "en",
    compact: false,
  });
  const ownSection = sections.find((s) => s.id === custom.id);
  assert.equal(ownSection?.muted, true);
  assert.equal(ownSection?.collapsed, true);
  const active = sections.flatMap((s) => s.rows).filter((r) => r.current);
  assert.equal(active.length, 1);
  assert.equal(active[0].id, channelId);
  assert.equal(active[0].title, row.channel.displayName);
  const favorite = updated.categories?.find((c) => c.id === favoritesId);
  assert.ok(favorite);
  const moved = await channels.updateSidebarCategoriesForTeamForUser({
    ...scope,
    sidebarCategoryWithChannels: [
      { ...collapsed, channelIds: [] },
      { ...favorite, channelIds: [channelId, ...(favorite.channelIds ?? [])] },
    ],
  });
  assert.deepEqual(moved.find((c) => c.id === favoritesId)?.channelIds, [
    channelId,
  ]);
  assert.equal(
    moved.find((c) => c.id === custom.id)?.channelIds?.length ?? 0,
    0,
  );
  assert.ok(moved.some((c) => c.id === custom.id));
  const reread = await channels.getSidebarCategoriesForTeamForUser(scope);
  assert.deepEqual(
    reread.categories
      ?.filter((c) => c.channelIds?.includes(channelId))
      .map((c) => c.id),
    [favoritesId],
  );
  assert.deepEqual(
    await channels.removeSidebarCategoryForTeamForUser({
      ...scope,
      categoryId: custom.id,
    }),
    { status: "OK" },
  );
  const afterDelete = await channels.getSidebarCategoriesForTeamForUser(scope);
  assert.deepEqual(
    afterDelete.order,
    order.filter((id) => id !== custom.id),
  );
  assert.equal(
    afterDelete.categories?.some((c) => c.id === custom.id),
    false,
  );
  const actions = accountSidebarCategories(
    config,
    userId,
    (operation, signal) => operation(signal ?? new AbortController().signal),
  );
  const empty = await actions.createCustomCategory(teamId, "Empty case", []);
  assert.deepEqual(empty.channelIds, []);
  const filled = await actions.createCustomCategory(teamId, "One room", [
    channelId,
    channelId,
  ]);
  assert.deepEqual(filled.channelIds, [channelId]);
  const beforeRemoval =
    await channels.getSidebarCategoriesForTeamForUser(scope);
  assert.deepEqual(beforeRemoval.order?.slice(0, 2), [filled.id, empty.id]);
  assert.deepEqual(
    beforeRemoval.categories?.find((c) => c.id === empty.id)?.channelIds,
    [],
  );
  assert.deepEqual(
    beforeRemoval.categories?.find((c) => c.id === filled.id)?.channelIds,
    [channelId],
  );
  await actions.removeCustomCategory(teamId, filled.id);
  await actions.removeCustomCategory(teamId, empty.id);
  const restoredSidebar =
    await channels.getSidebarCategoriesForTeamForUser(scope);
  assert.ok(
    !restoredSidebar.order?.includes(empty.id) &&
      !restoredSidebar.order?.includes(filled.id),
  );
  assert.deepEqual(
    restoredSidebar.categories
      ?.filter((c) => c.channelIds?.includes(channelId))
      .map((c) => c.id),
    [channelsId],
  );
  assert.deepEqual(
    await observer.getSidebarCategoriesForTeamForUser(scope),
    observerBefore,
  );
  const edited = await actions.createCustomCategory(teamId, "Before edits", [
    directIdToRead,
  ]);
  const directPreference = {
    user_id: userId,
    category: "direct_channel_show",
    name: otherUserId,
  };
  await fixture("PUT", "users/me/preferences", [
    { ...directPreference, value: "false" },
  ]);
  try {
    const hiddenPreferences = await preferences.getPreferences({
      userId: "me",
    });
    assert.ok(hiddenPreferences);
    const hiddenDirectory = await loadTeamDirectory(config, userId, teamId);
    const section = visibleSidebar(
      { data: projectTeamSidebar(hiddenDirectory), selectedChannel: channelId },
      {
        preferences: workspacePreferences(
          userId,
          hiddenPreferences,
          settings,
          license,
        ),
        userId,
        profiles: indexChannelProfiles(peers),
        locale: "en",
        compact: false,
      },
    ).find((row) => row.id === edited.id);
    assert.ok(section);
    assert.deepEqual(section.rows, []);
    const renamed = await actions.updateSidebarCategory(teamId, edited.id, {
      field: "displayName",
      value: "Winter",
    });
    assert.deepEqual(renamed.channelIds, [directIdToRead]);
    const afterRename =
      await channels.getSidebarCategoriesForTeamForUser(scope);
    assert.deepEqual(
      afterRename.categories?.find((row) => row.id === edited.id)?.channelIds,
      [directIdToRead],
    );
  } finally {
    await fixture("PUT", "users/me/preferences", [
      { ...directPreference, value: "true" },
    ]);
  }
  await actions.updateSidebarCategory(teamId, edited.id, {
    field: "collapsed",
    value: true,
  });
  await actions.updateSidebarCategory(teamId, edited.id, {
    field: "sorting",
    value: "recent",
  });
  await actions.updateSidebarCategory(teamId, edited.id, {
    field: "muted",
    value: true,
  });
  await actions.moveSidebarChannels(
    teamId,
    edited.id,
    [channelId, directIdToRead],
    "menu",
  );
  await actions.moveSidebarCategory(teamId, edited.id, favoritesId);
  const personal = await channels.getSidebarCategoriesForTeamForUser(scope);
  const winter = personal.categories?.find((row) => row.id === edited.id);
  assert.ok(winter);
  assert.deepEqual(winter.channelIds, [channelId, directIdToRead]);
  assert.equal(winter.displayName, "Winter");
  assert.equal(winter.muted, true);
  assert.equal(winter.collapsed, true);
  assert.equal(winter.sorting, "recent");
  assert.ok(
    personal.order &&
      personal.order[personal.order.indexOf(favoritesId) + 1] === edited.id,
  );
  const membership = () =>
    channels.getChannelMember({ userId: "me", channelId });
  assert.equal((await membership()).notifyProps?.markUnread, "mention");
  await actions.moveSidebarChannels(teamId, directId, [directIdToRead], "menu");
  await actions.moveSidebarChannels(teamId, channelsId, [channelId], {
    after: null,
  });
  assert.equal((await membership()).notifyProps?.markUnread, "all");
  const returned = await channels.getSidebarCategoriesForTeamForUser(scope);
  assert.ok(
    returned.categories
      ?.find((row) => row.id === directId)
      ?.channelIds?.includes(directIdToRead),
  );
  const regular = returned.categories?.find((row) => row.id === channelsId);
  assert.ok(regular?.channelIds?.includes(channelId));
  assert.equal(regular?.sorting, "manual");
  assert.deepEqual(
    returned.categories?.find((row) => row.id === edited.id)?.channelIds,
    [],
  );
  await actions.removeCustomCategory(teamId, edited.id);
  for (const method of ["POST", "DELETE"] as const) {
    for (const applied of [true, false]) {
      const name = `Recovery ${method} ${applied}`;
      const existing =
        method === "DELETE"
          ? await actions.createCustomCategory(teamId, name, [])
          : null;
      const traffic: string[] = [];
      const transport = new Configuration({
        basePath: base,
        accessToken: token,
        fetchApi: async (url, init) => {
          const verb = String(init?.method);
          traffic.push(verb);
          if (verb !== method) return fetch(url, init);
          if (applied) {
            const response = await fetch(url, init);
            assert.equal(response.status, 200);
            await response.arrayBuffer();
          }
          throw new TypeError("The test discarded the category response.", {
            cause: "network",
          });
        },
      });
      const recovering = accountSidebarCategories(
        transport,
        userId,
        (operation, signal) =>
          operation(signal ?? new AbortController().signal),
      );
      await assert.rejects(
        existing
          ? recovering.removeCustomCategory(teamId, existing.id)
          : recovering.createCustomCategory(teamId, name, []),
      );
      const saved = await new ChannelsApi(
        transport,
      ).getSidebarCategoriesForTeamForUser(scope);
      const row = saved.categories?.find((item) =>
        existing ? item.id === existing.id : item.displayName === name,
      );
      assert.equal(Boolean(row), existing ? !applied : applied);
      assert.deepEqual(traffic, [method, "GET"]);
      if (row) {
        assert.ok(row.id);
        await actions.removeCustomCategory(teamId, row.id);
      }
    }
  }
  assert.deepEqual(
    await observer.getSidebarCategoriesForTeamForUser(scope),
    observerBefore,
  );
  const denied = (e: unknown) =>
    e instanceof ResponseError && e.response.status === 403;
  await assert.rejects(
    preferences.getPreferences({ userId: otherUserId }),
    denied,
  );
  await assert.rejects(
    channels.getSidebarCategoriesForTeamForUser({
      userId: otherUserId,
      teamId,
    }),
    denied,
  );
}

export async function checkChannelFavorites(
  config: Configuration,
  accountId: string,
  firstTeam: string,
  secondTeam: string,
  channel: string,
  direct: string,
  group: string,
) {
  const actions = accountSidebarCategories(
    config,
    accountId,
    (operation, signal) => operation(signal ?? new AbortController().signal),
  );
  async function catalog(teamId: string) {
    return projectTeamSidebar(
      await loadTeamDirectory(config, accountId, teamId),
    );
  }
  async function move(teamId: string, id: string, kind: string) {
    const from = await catalog(teamId);
    const target = from.categories.find((item) => item.kind === kind);
    assert.ok(target);
    await actions.moveSidebarChannels(teamId, target.id, [id], "menu");
    const confirmed = await catalog(teamId);
    const destination = confirmed.categories.find((item) => item.kind === kind);
    assert.equal(destination?.sorting, target.sorting);
    assert.deepEqual(
      confirmed.categories
        .filter((item) => item.channelIds.includes(id))
        .map((item) => item.kind),
      [kind],
    );
  }
  for (const [id, ordinary] of [
    [channel, "channels"],
    [direct, "direct_messages"],
  ] as const) {
    await move(firstTeam, id, "favorites");
    await move(firstTeam, id, ordinary);
  }
  await move(firstTeam, group, "favorites");
  assert.equal(
    (await catalog(secondTeam)).categories
      .find((row) => row.kind === "favorites")
      ?.channelIds.includes(group),
    false,
  );
  await move(secondTeam, group, "favorites");
  assert.equal(
    (await catalog(firstTeam)).categories
      .find((row) => row.kind === "favorites")
      ?.channelIds.includes(group),
    true,
  );
  await move(firstTeam, group, "direct_messages");
  assert.equal(
    (await catalog(secondTeam)).categories
      .find((row) => row.kind === "favorites")
      ?.channelIds.includes(group),
    true,
  );
  await move(secondTeam, group, "direct_messages");
}
