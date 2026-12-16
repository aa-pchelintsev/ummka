import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { latestReactionTarget } from "../../../src/channels/latest-reaction-target.ts";
import { nextPostDestinationStep } from "../../../src/channels/post-destination-step.ts";
import { accountBookmarkChanges } from "../../../src/mattermost/account-bookmark-changes.ts";
import { accountChannelReadState } from "../../../src/mattermost/account-channel-read-state.ts";
import { readManagedChannelCategories } from "../../../src/mattermost/account-managed-channel-categories.ts";
import { readChannelBookmarks } from "../../../src/mattermost/channel-bookmarks.ts";
import { channelHistoryPage } from "../../../src/mattermost/channel-history-page.ts";
import { readChannelIdentity } from "../../../src/mattermost/channel-identity.ts";
import { readChannelMemberCandidates } from "../../../src/mattermost/channel-member-directory.ts";
import { readChannelMemberState } from "../../../src/mattermost/channel-membership-write.ts";
import { channelPostChanges } from "../../../src/mattermost/channel-post-records.ts";
import {
  channelProfile,
  conversationName,
  indexChannelProfiles,
} from "../../../src/mattermost/channel-profiles.ts";
import { parseChannelsLink } from "../../../src/mattermost/channels-link.ts";
import { resolveConversationIdentifier } from "../../../src/mattermost/conversation-link-identifier.ts";
import {
  assembleFocusedHistory,
  readFocusedNeighbors,
} from "../../../src/mattermost/focused-history.ts";
import { receivedIntegrationCards } from "../../../src/mattermost/integration-cards.ts";
import { readPostAnchor } from "../../../src/mattermost/message-anchors.ts";
import {
  readGroupLinkDestination,
  readNamedChannelDestination,
} from "../../../src/mattermost/named-channel-destination.ts";
import { readPostDestination } from "../../../src/mattermost/post-destination.ts";
import {
  readThreadPage,
  type ThreadPageRequest,
} from "../../../src/mattermost/thread-page.ts";
import { loadVisibleProfiles } from "../../../src/mattermost/visible-profiles.ts";
import {
  BookmarksApi,
  ChannelsApi,
  Configuration,
  type Post,
  PostFromJSON,
  PostsApi,
  PostToJSON,
  ResponseError,
  SharedChannelsApi,
  UsersApi,
} from "../../../vendor/mattermost/index.js";
import { checkAccountPostFiles } from "./account-post-files.ts";
import { checkArchivedOwnChannelMembership } from "./archived-membership.ts";
import {
  allowFixtureBrowserSignIn,
  checkBrowserSignIn,
} from "./browser-sign-in.ts";
import { checkChannelArchive } from "./channel-archive.ts";
import { checkChannelAudience } from "./channel-audience.ts";
import { checkChannelAutocomplete } from "./channel-autocomplete.ts";
import { checkChannelDirectoryPages } from "./channel-directory-pages.ts";
import {
  checkChannelMemberDirectory,
  checkChannelMemberRoles,
} from "./channel-member-directory.ts";
import { checkChannelMembershipEvents } from "./channel-membership-events.ts";
import {
  checkChannelNotifications,
  checkPersonalNotificationUpdate,
} from "./channel-notifications.ts";
import { checkChannelPrivacy } from "./channel-privacy.ts";
import { checkChannelUploadPolicy } from "./channel-upload-policy.ts";
import { checkCollectionActions } from "./collection-actions.ts";
import { checkCommands } from "./commands.ts";
import { checkConversationCreation } from "./conversation-creation.ts";
import { checkCustomEmojiLookup } from "./custom-emoji.ts";
import { checkCustomUserStatus } from "./custom-user-status.ts";
import { checkDirectConversationLink } from "./direct-conversation-link.ts";
import { checkAccountEmojiTone } from "./emoji-tone.ts";
import { checkEventActions } from "./event-actions.ts";
import { checkEventConfiguration } from "./event-configuration.ts";
import { checkEventStream } from "./event-stream.ts";
import { checkExactProfileReads } from "./exact-profile-reads.ts";
import { checkFileContent } from "./file-content.ts";
import { checkFileSearch } from "./file-search.ts";
import { uploadFixtureFile } from "./file-upload.ts";
import { checkFocusedConversation } from "./focused-conversation.ts";
import { checkFormattingBarPreferences } from "./formatting-bar.ts";
import { checkGuestTagPolicy } from "./guest-tag-policy.ts";
import { verifyHistoryRefresh } from "./history-refresh.ts";
import { checkIntegrationCards } from "./integration-cards.ts";
import { checkIntegrationImageProxy } from "./integration-image-proxy.ts";
import {
  checkGroupLink,
  checkJoinPostTarget,
  checkRequestLink,
} from "./join-post-target.ts";
import { checkKnownConversationVisibility } from "./known-conversation-visibility.ts";
import { checkMacNotifications } from "./mac-notifications.ts";
import {
  checkChannelRoster,
  checkEmptyTeamDirectory,
  checkNavigationMemberships,
  checkOwnMembershipChanges,
} from "./memberships.ts";
import { checkMentionLimit } from "./mention-limit.ts";
import { checkMentionText } from "./mention-text.ts";
import { checkMobileFilePolicy } from "./mobile-file-policy.ts";
import { checkNamedRoutes } from "./named-channel.ts";
import { checkOwnChannelJoinRequests } from "./own-channel-join-request.ts";
import { checkOwnProfileFields } from "./own-profile-fields.ts";
import { checkPostAcknowledgementRefusals } from "./post-acknowledgements.ts";
import { checkPostAttributionPriority } from "./post-attribution-priority.ts";
import {
  checkPostCollections,
  checkSavedPageBoundary,
} from "./post-collections.ts";
import { checkPostEditHistory } from "./post-edit-history.ts";
import { checkPostEditWindow } from "./post-edit-window.ts";
import {
  checkPostMutations,
  checkPreviouslyAcceptedPost,
} from "./post-mutations.ts";
import { checkPublishedPostPriority } from "./post-priority-create.ts";
import { checkPostReminder } from "./post-reminder.ts";
import { checkPostSearch } from "./post-search.ts";
import { checkPostWebhookOrigin } from "./post-webhook-origin.ts";
import { checkPresencePolicy } from "./presence-policy.ts";
import { checkPrivateRoster } from "./private-roster.ts";
import { checkProfileImage } from "./profile-image.ts";
import { checkProfileReads } from "./profile-reads.ts";
import { checkPublishedPostDocument } from "./published-post-document.ts";
import { checkReactionActions } from "./reaction-actions.ts";
import { checkReactionLimit } from "./reaction-limit.ts";
import { checkPostReactions } from "./reactions.ts";
import { checkReadStateEvents } from "./read-state-events.ts";
import { checkRecentMentions } from "./recent-mentions.ts";
import { checkRecipientDirectory } from "./recipient-directory.ts";
import { checkResultTraversal } from "./result-traversal.ts";
import { checkRoleReads } from "./role-reads.ts";
import { checkSparseSavedPages } from "./saved-page-access.ts";
import { checkScheduleRefusals } from "./scheduled-posts.ts";
import { checkSearchScopePolicy } from "./search-scope.ts";
import { expectedNavigationPost } from "./search-target.ts";
import { checkChannelFavorites, checkSidebarReads } from "./sidebar.ts";
import { checkSidebarCounters } from "./sidebar-counters.ts";
import { checkSidebarDisplaySettings } from "./sidebar-display-settings.ts";
import { checkSyncedDrafts } from "./synced-drafts.ts";
import { checkTeamChannelChanges } from "./team-channel-changes.ts";
import { checkTeamChannelSearch } from "./team-channel-search.ts";
import {
  checkTeamEmailInvite,
  checkTeamGuestInvite,
} from "./team-email-invite.ts";
import { checkTeamIcon } from "./team-icon.ts";
import { checkTeamInviteLink } from "./team-invite-link.ts";
import { checkTeamMemberAddition } from "./team-member-addition.ts";
import { checkTeamMemberRoles } from "./team-member-roles.ts";
import { checkTeamProfile } from "./team-profile.ts";
import { checkThreadFollow } from "./thread-follow.ts";
import { checkThreadList } from "./thread-list.ts";
import { checkThreadObservation } from "./thread-observation.ts";
import { checkThreadPageTies } from "./thread-page-ties.ts";
import { checkThreadReadState } from "./thread-read-state.ts";
import { checkThreadSummary } from "./thread-summary.ts";
import { checkThreadUnreadPost } from "./thread-unread-post.ts";
import { checkThreadWindow } from "./thread-window.ts";
import { checkUnreadThreadWindow } from "./unread-thread-window.ts";
import { checkUserNotifications } from "./user-notifications.ts";
import { checkUserPresence } from "./user-presence.ts";
import { checkUserTimezone } from "./user-timezone.ts";

const base = "http://mattermost:8065";
const version = process.argv[2];
const config = await fetch(`${base}/api/v4/config/client?format=old`);
assert.equal(config.status, 200);
assert.equal((await config.json()).Version, version);

async function create(route: string, body: object, token?: string) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${base}/api/v4/${route}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, `Create fixture at ${route}: HTTP ${response.status}`);
  return response;
}

const username = "history-fixture";
const password = `${randomBytes(24).toString("hex")}aA7!`;
const user = await (
  await create("users", {
    username,
    password,
    email: "history+lookup?#%42@example.test",
    position: "Fixture engineer",
    first_name: "Profile",
    last_name: "Fixture",
  })
).json();
const login = await create("users/login", { login_id: username, password });
assert.equal(login.status, 200);
const token =
  login.headers.get("token") ?? assert.fail("Missing fixture session");
assert.equal((await login.json()).id, user.id);
const authorization = { Authorization: `Bearer ${token}` };
const me = await fetch(`${base}/api/v4/users/me`, { headers: authorization });
assert.equal(me.status, 200);
assert.equal((await me.json()).id, user.id);
const team = await (
  await create(
    "teams",
    {
      name: "fixture",
      display_name: "Fixture",
      type: "O",
      allow_open_invite: true,
    },
    token,
  )
).json();
const session = new Configuration({ basePath: base, accessToken: token });
const channels = await new ChannelsApi(session).getChannelsForTeamForUser({
  userId: "me",
  teamId: team.id,
});
const channel = channels.find((c) => c.name === "town-square");
assert.ok(channel?.id);
const channelId = channel.id;
async function message(text: string, rootId?: string, createAt?: number) {
  return (
    await create(
      "posts",
      {
        channel_id: channelId,
        message: text,
        root_id: rootId,
        create_at: createAt,
      },
      token,
    )
  ).json();
}
const imageUrl = "http://images.example.test:8099/sample.png";
const image = await message(`![sample](${imageUrl})`);
const root = await message("Root message");
const reply = await message("One reply", root.id);
const queries: URLSearchParams[] = [];
const posts = new PostsApi(
  new Configuration({
    basePath: base,
    accessToken: token,
    fetchApi: async (input, init) => {
      const request = new Request(input, init);
      queries.push(new URL(request.url).searchParams);
      return fetch(request);
    },
  }),
);
const page = { channelId, page: 0, perPage: 60 };
const ordinary = await posts.getPostsForChannel(page);
assert.ok(
  ordinary.order?.includes(root.id) && ordinary.order.includes(reply.id),
);
assert.equal(ordinary.posts?.[reply.id]?.rootId, root.id);
const savedById = new Map(
  channelPostChanges(channelId, ordinary)
    .filter((row) => row.kind === "save")
    .map((row) => [row.id, row]),
);
const savedInOrder = (ordinary.order ?? []).flatMap((id) => {
  const record = savedById.get(id);
  return record ? [record] : [];
});
const lastVisible = savedInOrder.find((row) => !row.type.startsWith("system_"));
assert.ok(
  lastVisible && [root.id, reply.id, image.id].includes(lastVisible.id),
);
assert.equal(latestReactionTarget(channelId, savedInOrder), lastVisible.id);
assert.equal(latestReactionTarget(channelId, savedInOrder, root.id), reply.id);
assert.equal(latestReactionTarget(channelId, savedInOrder, image.id), image.id);

assert.equal(ordinary.firstInaccessiblePostTime, 0);
const size = ordinary.posts?.[image.id]?.metadata?.images?.[imageUrl];
assert.deepEqual(size, { height: 3, width: 4, format: "png", frameCount: 0 });
assert.equal(ordinary.posts?.[image.id]?.message, image.message);
assert.equal(ordinary.posts?.[image.id]?.messageSource, undefined);

const collapsed = await posts.getPostsForChannel({
  ...page,
  collapsedThreads: true,
  collapsedThreadsExtended: true,
  skipFetchThreads: false,
});
assert.ok(
  collapsed.order?.includes(root.id) && !collapsed.order.includes(reply.id),
);
const summary = collapsed.posts?.[root.id];
assert.equal(summary?.replyCount, 1);
assert.equal(summary?.lastReplyAt, reply.create_at);
assert.equal(summary?.isFollowing, true);
assert.deepEqual(
  summary?.participants?.map((p) => p.id),
  [user.id],
);
assert.equal(collapsed.firstInaccessiblePostTime, 0);
assert.deepEqual(
  queries.map((query) => Object.fromEntries(query)),
  [
    { page: "0", per_page: "60" },
    {
      page: "0",
      per_page: "60",
      collapsedThreads: "true",
      collapsedThreadsExtended: "true",
      skipFetchThreads: "false",
    },
  ],
);
const anonymous = new PostsApi(new Configuration({ basePath: base }));
const failure = await anonymous.getPostsForChannel(page).then(
  () => assert.fail("Expected an anonymous HTTP error"),
  (error: unknown) => error,
);
assert.ok(failure instanceof ResponseError);
assert.equal(failure.response.status, 401);
const publicError = await failure.response.json();
assert.equal(publicError.status_code, 401);
for (const field of ["id", "message", "request_id"]) {
  assert.equal(typeof publicError[field], "string");
  assert.ok(publicError[field].length > 0);
}
// A public channel can be visible before joining. A DM has no team at all.
const memberPosts = new PostsApi(session);
const expectedContext = {
  channelId,
  channelType: channel.type,
  channelDisplayName: channel.displayName,
  hasJoinedChannel: true,
  teamId: team.id,
  teamType: "O",
  teamDisplayName: team.display_name,
  hasJoinedTeam: true,
};
for (const post of [root, reply])
  assert.deepEqual(
    await memberPosts.getPostInfo({ postId: post.id }),
    expectedContext,
  );

const memberTarget = await readPostDestination(memberPosts, reply.id);
assert.deepEqual(memberTarget, {
  postId: reply.id,
  channel: {
    id: channelId,
    kind: channel.type,
    displayName: channel.displayName,
    joined: true,
  },
  team: {
    id: team.id,
    kind: "O",
    displayName: team.display_name,
    joined: true,
  },
});

const readerLogin = {
  login_id: "context-reader",
  password: `${randomBytes(24).toString("hex")}aA7!`,
};
const reader = await (
  await create("users", {
    username: readerLogin.login_id,
    password: readerLogin.password,
    email: "reader@example.test",
  })
).json();
const readerToken = (await create("users/login", readerLogin)).headers.get(
  "token",
);
assert.ok(readerToken);
await checkChannelDirectoryPages(
  base,
  create,
  token,
  { token: readerToken, userId: reader.id },
  version,
);
await checkRoleReads(base, readerToken, reader.id, version);
const readerPosts = new PostsApi(
  new Configuration({ basePath: base, accessToken: readerToken }),
);
const open = await readerPosts.getPostInfoRaw({ postId: root.id });
assert.equal(open.raw.status, 200);
assert.deepEqual(await open.value(), {
  ...expectedContext,
  hasJoinedChannel: false,
  hasJoinedTeam: false,
});

// The fixture administrator can view a recently created team before joining any of its channels.
const emptyTeam = await (
  await create(
    "teams",
    { name: "directory-empty", display_name: "Empty", type: "O" },
    readerToken,
  )
).json();
await checkEmptyTeamDirectory(session, user.id, emptyTeam.id);

const dm = await (
  await create("channels/direct", [user.id, reader.id], token)
).json();
const dmPost = await (
  await create("posts", { channel_id: dm.id, message: "Direct message" }, token)
).json();
const direct = await readerPosts.getPostInfo({ postId: dmPost.id });
assert.deepEqual(direct, {
  channelId: dm.id,
  channelType: "D",
  channelDisplayName: dm.display_name,
  hasJoinedChannel: true,
  teamId: "",
  teamType: "",
  teamDisplayName: "",
  hasJoinedTeam: false,
});

const directTarget = await readPostDestination(readerPosts, dmPost.id);
assert.equal(directTarget.channel.id, dm.id);
assert.equal(directTarget.channel.joined, true);
assert.equal(directTarget.team, null);
const publicTarget = await readPostDestination(readerPosts, root.id);
assert.equal(publicTarget.channel.joined, false);
assert.equal(publicTarget.team?.joined, false);
assert.deepEqual(nextPostDestinationStep(memberTarget, null), {
  kind: "readPost",
  teamId: team.id,
  channelId,
  postId: reply.id,
});
assert.deepEqual(nextPostDestinationStep(publicTarget, null), {
  kind: "joinTeam",
  team: publicTarget.team,
});
assert.deepEqual(nextPostDestinationStep(directTarget, null), {
  kind: "selectTeam",
});

const closed = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "closed-fixture",
      display_name: "Closed fixture",
      type: "P",
    },
    token,
  )
).json();
const closedPost = await (
  await create(
    "posts",
    { channel_id: closed.id, message: "Private fixture" },
    token,
  )
).json();
// Both viewers may read the parent DM. Only the author may read the private source.
const permalinkParent = await new PostsApi(session).createPost({
  createPostRequest: {
    channelId: dm.id,
    message: `${base}/${team.name}/pl/${closedPost.id}`,
  },
});
assert.ok(permalinkParent.id);
const authorizedParent = await new PostsApi(session).getPost({
  postId: permalinkParent.id,
});
assert.equal(authorizedParent.metadata?.embeds?.[0]?.type, "permalink");
assert.deepEqual(
  receivedIntegrationCards(authorizedParent, "complete")[0].linkPreview,
  {
    kind: "permalink",
    postId: closedPost.id,
    channelId: closed.id,
    team: team.name,
    channelName: closed.display_name,
    channelType: "P",
  },
);
const privateParent = await readerPosts.getPost({ postId: permalinkParent.id });
assert.ok(
  !privateParent.metadata?.embeds?.some((embed) => embed.type === "permalink"),
);
const closedMember = await new ChannelsApi(session).getChannelMember({
  channelId: closed.id,
  userId: "me",
});
await checkReactionActions(
  base,
  { id: user.id, token },
  { id: reader.id, token: readerToken },
  dm.id,
);
console.log(
  `Mattermost ${version} verified two users joining and leaving one reaction at the distinct emoji limit.`,
);
assert.equal(closedMember.userId, user.id);
assert.equal(closedMember.channelId, closed.id);
const closedReader = new ChannelsApi(
  new Configuration({ basePath: base, accessToken: readerToken }),
);
const bookmarkDirectory = new BookmarksApi(
  new Configuration({ basePath: base, accessToken: readerToken }),
);
const bookmarkTarget = { channelId: dm.id, bookmarkId: "b".repeat(26) };
for (const request of [
  () => bookmarkDirectory.listChannelBookmarksForChannel({ channelId: dm.id }),
  () =>
    bookmarkDirectory.createChannelBookmark({
      channelId: dm.id,
      createChannelBookmarkRequest: {
        type: "link",
        displayName: "Guide",
        linkUrl: "https://example.org/guide",
      },
    }),
  () =>
    bookmarkDirectory.updateChannelBookmark({
      ...bookmarkTarget,
      updateChannelBookmarkRequest: { emoji: "" },
    }),
  () =>
    bookmarkDirectory.updateChannelBookmarkSortOrder({
      ...bookmarkTarget,
      body: 0,
    }),
  () => bookmarkDirectory.deleteChannelBookmark(bookmarkTarget),
]) {
  const failure = await request().catch((error: unknown) => error);
  assert.ok(failure instanceof ResponseError);
  assert.equal(failure.response.status, 501);
  assert.equal(
    (await failure.response.json()).id,
    "api.channel.bookmark.channel_bookmark.license.error",
  );
}
console.log(
  `Mattermost ${version} verified the license response for reading, creating, editing, sorting and deleting channel bookmarks.`,
);
const accountBookmarks = accountBookmarkChanges(
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  (operation, signal) => operation(signal ?? new AbortController().signal),
);
const linkUrl = "https://example.org/guide";
const accountBookmark = {
  id: bookmarkTarget.bookmarkId,
  destination: { kind: "link" as const, href: linkUrl },
};
for (const mutate of [
  () =>
    accountBookmarks.createChannelBookmark(dm.id, {
      type: "link",
      displayName: "Guide",
      linkUrl,
    }),
  () =>
    accountBookmarks.updateChannelBookmark(dm.id, accountBookmark, {
      emoji: "",
    }),
  () => accountBookmarks.moveChannelBookmark(dm.id, accountBookmark.id, 0),
  () => accountBookmarks.deleteChannelBookmark(dm.id, accountBookmark),
]) {
  const failure = await mutate().catch((cause: unknown) => cause);
  assert.ok(failure instanceof ResponseError);
  assert.equal(failure.response.status, 501);
  const body = await failure.response.json();
  assert.equal(body.status_code, 501);
  assert.equal(body.id, "api.channel.bookmark.channel_bookmark.license.error");
}
console.log(
  `Mattermost ${version} verified 501 status and license code through all four account bookmark commands.`,
);
assert.deepEqual(
  await readChannelBookmarks(
    new Configuration({ basePath: base, accessToken: readerToken }),
    dm.id,
  ),
  { kind: "unlicensed" },
);
await checkChannelMemberDirectory(
  base,
  readerToken,
  dm.id,
  closed.id,
  user.id,
  reader.id,
  username,
);
console.log(
  `Mattermost ${version} verified channel member paging, search, roles and private access.`,
);
await checkChannelAudience(
  base,
  team.id,
  { id: dm.id, postId: dmPost.id },
  closed.id,
  { id: user.id, token },
  { id: reader.id, token: readerToken },
);
console.log(
  `Mattermost ${version} verified channel audience counts, timezones, private access and the exact account group query with the stock license error.`,
);
await checkChannelRoster(closedReader, closed.id, dm.id, [user.id, reader.id]);
for (const [caller, target, status] of [
  [closedReader, closed.id, 403],
  [closedReader, "z".repeat(26), 404],
  [new ChannelsApi(new Configuration({ basePath: base })), dm.id, 401],
] as const) {
  await assert.rejects(
    readChannelIdentity(caller, target),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === status,
  );
}
await assert.rejects(
  closedReader.getChannelMember({ channelId: closed.id, userId: user.id }),
  (e: unknown) => e instanceof ResponseError && e.response.status === 403,
);
await assert.rejects(
  new ChannelsApi(new Configuration({ basePath: base })).getChannelMember({
    channelId: closed.id,
    userId: "me",
  }),
  (e: unknown) => e instanceof ResponseError && e.response.status === 401,
);
await assert.rejects(
  readPostDestination(readerPosts, closedPost.id),
  (e: unknown) => e instanceof ResponseError && e.response.status === 404,
);
await assert.rejects(
  anonymous.getPostInfo({ postId: root.id }),
  (e: unknown) => e instanceof ResponseError && e.response.status === 401,
);
console.log(
  `Mattermost ${version} verified post context for members, nonmembers, a DM, and private posts.`,
);

assert.equal(reader.roles, "system_user");
await checkPostReminder(readerPosts, {
  userId: reader.id,
  otherUserId: user.id,
  postId: dmPost.id,
  privatePostId: closedPost.id,
  targetTime: Math.floor(Date.now() / 1000) + 7200,
});
console.log(
  `Mattermost ${version} verified a signed post reminder and both permission refusals.`,
);

const lastReply = await message("Second reply", root.id);
const threadQuery = {
  perPage: 60,
  direction: "down",
  skipFetchThreads: false,
  collapsedThreads: false,
  collapsedThreadsExtended: false,
};
for (const post of [root, reply]) {
  const thread = await memberPosts.getPostThread({
    ...threadQuery,
    postId: post.id,
  });
  assert.deepEqual(
    thread.order,
    post.id === root.id
      ? [root.id, reply.id, lastReply.id]
      : [reply.id, root.id, lastReply.id],
  );
  assert.equal(thread.posts?.[reply.id]?.rootId, root.id);
  assert.equal(thread.posts?.[lastReply.id]?.message, "Second reply");
  assert.equal(thread.firstInaccessiblePostTime, 0);
  assert.equal(thread.hasNext, false);
}
const partialThread = await readThreadPage(memberPosts, {
  channelId,
  rootId: root.id,
  collapsedThreads: true,
  direction: "up",
  perPage: 1,
});
assert.equal(partialThread.kind, "page");
assert.equal(partialThread.replies.length, 1);
assert.equal(partialThread.root.replyCount, 2);
assert.equal(partialThread.root.lastReplyAt, lastReply.create_at);
const firstPage = await memberPosts.getPostThread({
  postId: root.id,
  perPage: 1,
  direction: "down",
});
assert.deepEqual(firstPage.order, [root.id]);
assert.equal(firstPage.hasNext, true);
for (const [id, rootId, replyCount] of [
  [root.id, "", 2],
  [image.id, "", 0],
  [lastReply.id, root.id, undefined],
] as const) {
  const single = await memberPosts.getPostRaw({ postId: id });
  assert.equal(single.raw.status, 200);
  const row = await single.value();
  assert.equal(row.id, id);
  assert.equal(row.channelId, channelId);
  assert.equal(row.rootId, rootId);
  assert.deepEqual(await readPostAnchor(memberPosts, id), {
    postId: id,
    channelId,
    rootId: rootId || null,
    ...(replyCount !== undefined && { replyCount }),
    post: expectedNavigationPost(row),
  });
}
await assert.rejects(
  memberPosts.getPost({ postId: "m".repeat(26) }),
  (error: unknown) =>
    error instanceof ResponseError && error.response.status === 404,
);

await assert.rejects(
  readThreadPage(anonymous, {
    channelId,
    rootId: root.id,
    collapsedThreads: true,
    direction: "up",
  }),
  (error: unknown) =>
    error instanceof ResponseError && error.response.status === 401,
);
const followingPage = await memberPosts.getPostThread({
  postId: root.id,
  perPage: 1,
  direction: "down",
  fromPost: reply.id,
  fromCreateAt: reply.create_at,
});
assert.deepEqual(followingPage.order, [root.id, lastReply.id]);
assert.equal(followingPage.hasNext, false);
await assert.rejects(
  memberPosts.getPostThread({ postId: root.id, updatesOnly: true }),
  (e: unknown) => e instanceof ResponseError && e.response.status === 400,
);
await assert.rejects(
  anonymous.getPostThread({ postId: root.id }),
  (e: unknown) => e instanceof ResponseError && e.response.status === 401,
);
console.log(
  `Mattermost ${version} verified thread order for root and reply, cursor pagination and thread errors.`,
);

const followingRoot = await message("Following root");
for (const collapsedThreads of [false, true]) {
  const start = queries.length;
  const thread = await posts.getPostThread({
    postId: root.id,
    collapsedThreads,
  });
  const { after, before } = await readFocusedNeighbors(posts, {
    channelId,
    anchorId: root.id,
    perPage: 1,
    collapsedThreads,
  });
  assert.equal(queries.length - start, 3);
  const focused = assembleFocusedHistory({
    channelId,
    collapsedThreads,
    anchorId: root.id,
    after,
    thread,
    before,
  });
  assert.deepEqual(focused.order, [
    collapsedThreads ? followingRoot.id : reply.id,
    root.id,
    image.id,
  ]);
  assert.ok(
    focused.changes.some(
      (entry) =>
        entry.kind === "save" &&
        entry.id === reply.id &&
        entry.rootId === root.id,
    ),
  );
  assert.ok(
    focused.changes.some(
      (entry) =>
        entry.kind === "save" &&
        entry.id === lastReply.id &&
        entry.rootId === root.id &&
        entry.message === "Second reply",
    ),
  );
  assert.equal(focused.nextPostId, after.nextPostId);
  assert.equal(focused.prevPostId, before.prevPostId);
  assert.equal(focused.firstInaccessiblePostTime, 0);
  assert.deepEqual(focused.source, { kind: "focused", postId: root.id });
  for (const direction of ["before", "after"] as const) {
    const request = {
      ...page,
      perPage: 2,
      collapsedThreads,
      [direction]: root.id,
    };
    const result = await posts.getPostsForChannel(request);
    const visible = channelHistoryPage(request, result);
    assert.deepEqual(visible.source, { kind: direction, postId: root.id });
    assert.equal(visible.collapsedThreads, collapsedThreads);
    assert.deepEqual(visible.order, result.order);
    assert.equal(visible.prevPostId, result.prevPostId);
    assert.equal(visible.nextPostId, result.nextPostId);
    if (direction === "after")
      assert.equal(
        visible.order.at(-1),
        collapsedThreads ? followingRoot.id : reply.id,
      );
    else assert.equal(visible.order[0], image.id);
  }
}
console.log(
  `Mattermost ${version} verified the focused timeline with plain and collapsed threads.`,
);

// Pin state and the server's parsed hashtags are independent properties of each post.
const plainPost = await message("An ordinary post");
const taggedPost = await message("A post with #ummkatest");
for (const pinned of [false, true]) {
  if (pinned) {
    for (const post of [plainPost, taggedPost])
      await create(`posts/${post.id}/pin`, {}, token);
  }
  const response = await posts.getPostsForChannelRaw(page);
  const raw = await response.raw.clone().json();
  const model = await response.value();
  for (const [id, tags] of [
    [plainPost.id, ""],
    [taggedPost.id, "#ummkatest"],
  ]) {
    const wire = raw.posts[id];
    assert.equal(wire.is_pinned, pinned);
    assert.equal(wire.hashtags, tags);
    assert.equal(Object.hasOwn(wire, "hashtag"), false);
    const post = model.posts?.[id];
    assert.ok(post);
    assert.deepEqual(post, PostFromJSON(wire));
    assert.equal(post.isPinned, pinned);
    assert.equal(post.hashtags, tags);
    const encoded = JSON.parse(JSON.stringify(PostToJSON(post)));
    assert.equal(encoded.is_pinned, pinned);
    assert.equal(encoded.hashtags, tags);
    assert.equal(Object.hasOwn(encoded, "hashtag"), false);
  }
}
console.log(
  `Mattermost ${version} verified independent pin and hashtag values through the generated Post converters.`,
);

await create(
  `teams/${team.id}/members`,
  { team_id: team.id, user_id: reader.id },
  token,
);
await checkMacNotifications(
  session,
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  readerLogin.login_id,
  team.id,
  base,
  readerToken,
);
await checkIntegrationImageProxy(
  base,
  authorization,
  { token: readerToken, roles: reader.roles },
  channelId,
  version,
);
// Once enabled, the proxy rewrites displayed Markdown and keeps the author's source.
const proxyPage = await posts.getPostsForChannelRaw(page);
const proxyWire = (await proxyPage.raw.clone().json()).posts;
const proxyPosts = (await proxyPage.value()).posts;
assert.ok(proxyPosts);
const proxied = new URL("/api/v4/image", base);
proxied.searchParams.set("url", imageUrl);
assert.equal(proxyWire[image.id].message, `![sample](${proxied.href})`);
assert.equal(proxyWire[image.id].message_source, image.message);
assert.equal(Object.hasOwn(proxyWire[plainPost.id], "message_source"), false);
for (const id of [image.id, plainPost.id]) {
  const post: Post = proxyPosts[id];
  assert.deepEqual(post, PostFromJSON(proxyWire[id]));
  assert.equal(post.message, proxyWire[id].message);
  assert.equal(post.messageSource, proxyWire[id].message_source);
  const encoded = JSON.parse(JSON.stringify(PostToJSON(post)));
  assert.equal(encoded.message, proxyWire[id].message);
  assert.equal(encoded.message_source, proxyWire[id].message_source);
  assert.equal(Object.hasOwn(encoded, "message_source"), id === image.id);
}
console.log(
  `Mattermost ${version} verified original Markdown across image proxy rewrites.`,
);

const projection = channelPostChanges(channelId, { posts: proxyPosts });
const imageRecord = projection.find((entry) => entry.id === image.id);
assert.ok(imageRecord?.kind === "save");
assert.equal(imageRecord.message, proxyWire[image.id].message);
assert.equal(imageRecord.messageSource, image.message);
for (const id of [plainPost.id, taggedPost.id]) {
  const entry = projection.find((change) => change.id === id);
  assert.ok(entry?.kind === "save");
  assert.equal(entry.isPinned, true);
  assert.equal(entry.hashtags, proxyWire[id].hashtags);
  assert.equal(entry.messageSource, null);
}

assert.equal(reader.roles, "system_user");
const focusedReply = await readerPosts.getPostThread({
  postId: reply.id,
  perPage: 60,
  direction: "down",
  skipFetchThreads: false,
  collapsedThreads: true,
  collapsedThreadsExtended: true,
});
assert.deepEqual(focusedReply.order, [reply.id]);
assert.deepEqual(Object.keys(focusedReply.posts ?? {}), [reply.id]);
assert.equal(focusedReply.posts?.[reply.id]?.rootId, root.id);
assert.equal(focusedReply.hasNext, false);
// A system administrator importing history can preserve a reply created earlier than its root.
const importedAt = Date.now() - 360_000;
const imported = await message("Imported discussion", undefined, importedAt);
const early = await message(
  "First imported reply",
  imported.id,
  importedAt - 1000,
);
const tied = await message(
  "Second imported reply",
  imported.id,
  importedAt - 1000,
);
const late = await message(
  "Latest imported reply",
  imported.id,
  importedAt + 1000,
);
assert.equal(early.create_at, tied.create_at);
assert.equal(imported.create_at, importedAt);
for (const [thread, chronological] of [
  [root, [reply.id, lastReply.id]],
  [imported, [...[early.id, tied.id].sort(), late.id]],
] as const) {
  for (const collapsedThreads of [false, true]) {
    for (const direction of ["up", "down"] as const) {
      const ids: string[] = [],
        cursors: string[] = [];
      let cursor: ThreadPageRequest["cursor"];
      do {
        assert(
          cursors.length <= chronological.length,
          "Bounded thread cursor must terminate",
        );
        const page = await readThreadPage(readerPosts, {
          channelId,
          rootId: thread.id,
          collapsedThreads,
          direction,
          perPage: 1,
          cursor,
        });
        assert.equal(page.kind, "page");
        assert.equal(page.root.id, thread.id);
        ids.push(...page.replies.map((post) => post.id));
        cursor = page.next ?? undefined;
        if (cursor) cursors.push(cursor.id);
      } while (cursor);
      assert.deepEqual(
        ids,
        direction === "down" ? chronological : [...chronological].reverse(),
      );
      if (!collapsedThreads && thread.id === imported.id)
        assert(cursors.includes(imported.id));
    }
  }
}
await checkThreadWindow(readerPosts, channelId, imported.id, [
  ...[early.id, tied.id].sort(),
  late.id,
]);
await checkUnreadThreadWindow(
  readerPosts,
  reader.id,
  channelId,
  message,
  version,
);
console.log(
  `Mattermost ${version} verified ordinary-member thread pagination and reply anchors in both modes.`,
);

const joinable = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "membership-roundtrip",
      display_name: "Membership round trip",
      type: "O",
    },
    token,
  )
).json();
const memberApi = new ChannelsApi(
  new Configuration({ basePath: base, accessToken: readerToken }),
);
assert.equal(reader.roles, "system_user");
await checkUserTimezone(
  base,
  readerToken,
  reader.id,
  team.id,
  async (text, createAt) => {
    const post = await (
      await create(
        "posts",
        { channel_id: channelId, message: text, create_at: createAt },
        token,
      )
    ).json();
    assert.equal(post.create_at, createAt);
    return post.id;
  },
);
await checkUserNotifications(base, readerToken, token);
await checkChannelNotifications(memberApi, channelId);
const ownMembership = { channelId: joinable.id, userId: reader.id };
const beforeJoin = await memberApi.getChannelMembersForUser({
  teamId: team.id,
  userId: "me",
});
assert.ok(!beforeJoin.some((row) => row.channelId === joinable.id));
await checkPersonalNotificationUpdate(
  new Configuration({ basePath: base, accessToken: readerToken }),
  channelId,
  joinable.id,
);
const addition = await memberApi.addChannelMemberRaw({
  channelId: joinable.id,
  addChannelMemberRequest: { userId: reader.id },
});
assert.equal(addition.raw.status, 201);
const addedMember = await addition.value();
assert.equal(addedMember.userId, reader.id);
assert.equal(addedMember.channelId, joinable.id);
assert.equal(
  (await memberApi.getChannelMember(ownMembership)).userId,
  reader.id,
);
const removal = await memberApi.removeUserFromChannelRaw(ownMembership);
assert.equal(removal.raw.status, 200);
assert.equal((await removal.value()).status, "OK");
const afterLeave = await memberApi.getChannelMembersForUser({
  teamId: team.id,
  userId: "me",
});
assert.ok(!afterLeave.some((row) => row.channelId === joinable.id));
await assert.rejects(
  memberApi.addChannelMember({
    channelId: dm.id,
    addChannelMemberRequest: { userId: reader.id },
  }),
  (e: unknown) => e instanceof ResponseError && e.response.status === 400,
);

const extraTeam = await (
  await create(
    "teams",
    {
      name: "roles-fixture",
      display_name: "Membership fixture",
      type: "O",
      allow_open_invite: true,
    },
    token,
  )
).json();
await checkRecentMentions(session, readerToken, channelId, closed.id);
await checkPostSearch(
  session,
  new Configuration({ basePath: base, accessToken: readerToken }),
  team.id,
  channelId,
  extraTeam.id,
  version,
);
const otherSaverName = "collection-reader";
const otherSaverPassword = `${randomBytes(24).toString("hex")}aA7!`;
const otherSaver = await (
  await create("users", {
    username: otherSaverName,
    email: "collection-reader@example.test",
    password: otherSaverPassword,
  })
).json();
const otherSaverLogin = await create("users/login", {
  login_id: otherSaverName,
  password: otherSaverPassword,
});
const otherSaverToken = otherSaverLogin.headers.get("token");
assert.ok(otherSaverToken);
assert.equal(otherSaver.roles, "system_user");
await checkUserPresence(
  base,
  token,
  { id: reader.id, token: readerToken },
  { id: otherSaver.id, token: otherSaverToken },
);
await checkProfileImage(
  new Configuration({ basePath: base, accessToken: otherSaverToken }),
  reader.id,
  readerToken,
  token,
  version,
);
await checkPostCollections(
  { session, id: user.id },
  { id: reader.id, token: readerToken },
  {
    session: new Configuration({
      basePath: base,
      accessToken: otherSaverToken,
    }),
    id: otherSaver.id,
  },
  {
    channel: channelId,
    privateChannel: closed.id,
    direct: dm.id,
    team: team.id,
    otherTeam: extraTeam.id,
  },
  { older: plainPost.id, newer: taggedPost.id, direct: dmPost.id },
  version,
);
await checkFileSearch(
  session,
  new Configuration({ basePath: base, accessToken: readerToken }),
  authorization,
  team.id,
  channelId,
  extraTeam.id,
  version,
);
const sharedChannels = new SharedChannelsApi(
  new Configuration({ basePath: base, accessToken: readerToken }),
);
const dmCheck = sharedChannels.canUserDirectMessageRaw({
  userId: "me",
  otherUserId: user.id,
});
if (version === "12.1.0") {
  const reply = await dmCheck;
  assert.equal(reply.raw.status, 200);
  assert.equal((await reply.value()).canDm, true);
} else {
  await assert.rejects(
    dmCheck,
    (cause: unknown) =>
      cause instanceof ResponseError && cause.response.status === 404,
  );
}
console.log(
  `Mattermost ${version} verified the remote DM capability route for an ordinary member.`,
);
const managedApi = new ChannelsApi(
  new Configuration({ basePath: base, accessToken: readerToken }),
);
const memberConfig = await fetch(`${base}/api/v4/config/client?format=old`, {
  headers: { Authorization: `Bearer ${readerToken}` },
});
assert.equal(memberConfig.status, 200);
const hasManagedRoute = version === "12.1.0";
assert.equal(
  (await memberConfig.json()).FeatureFlagManagedChannelCategories,
  hasManagedRoute ? "true" : undefined,
);
const unavailableManaged = await managedApi
  .getManagedCategories({ teamId: team.id })
  .catch((error: unknown) => error);
assert.ok(unavailableManaged instanceof ResponseError);
assert.equal(unavailableManaged.response.status, hasManagedRoute ? 501 : 404);
assert.equal(
  (await unavailableManaged.response.json()).id,
  hasManagedRoute ? "api.license_error" : "api.context.404.app_error",
);
const managedRequests: string[] = [];
const accountManaged = await readManagedChannelCategories(
  new Configuration({
    basePath: base,
    accessToken: readerToken,
    fetchApi: async (input, init) => {
      const request = new Request(input, init);
      assert.equal(request.method, "GET");
      assert.equal(
        request.headers.get("Authorization"),
        `Bearer ${readerToken}`,
      );
      const url = new URL(request.url);
      managedRequests.push(url.pathname + url.search);
      return fetch(request);
    },
  }),
  team.id,
);
assert.deepEqual(accountManaged, { kind: "unavailable", teamId: team.id });
assert.deepEqual(managedRequests, [
  "/api/v4/config/client?format=old",
  ...(hasManagedRoute
    ? [`/api/v4/teams/${team.id}/channels/managed_categories`]
    : []),
]);
console.log(
  `Mattermost ${version} signed managed categories: ${
    hasManagedRoute
      ? "true flag, one team request, 501 api.license_error"
      : "flag absent, no team request"
  }.`,
);
await checkNavigationMemberships(
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  { session, userId: user.id },
  team.id,
  extraTeam.id,
  channelId,
  dm.id,
);
await checkOwnMembershipChanges(
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  team.id,
  extraTeam.id,
  joinable.id,
);
const soleMemberChannel = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "sole-member-archive",
      display_name: "Sole member archive",
      type: "P",
    },
    readerToken,
  )
).json();
await checkArchivedOwnChannelMembership(
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  team.id,
  soleMemberChannel.id,
  authorization,
  version,
);
await checkJoinPostTarget(
  session,
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  team.id,
  joinable.id,
  extraTeam.id,
);
console.log(
  `Mattermost ${version} verified channel and team roles, active and removed membership and anonymous HTTP 401.`,
);
await checkSidebarCounters(
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  team.id,
  channelId,
  readerLogin.login_id,
  message,
  dm.id,
  () =>
    Promise.all([
      message("A new root for the bulk read"),
      create(
        "posts",
        { channel_id: dm.id, message: "Another unread direct post" },
        token,
      ),
    ]),
);
console.log(
  `Mattermost ${version} verified root and reply counters through a channel view.`,
);
await checkThreadFollow(
  new Configuration({ basePath: base, accessToken: readerToken }),
  new Configuration({ basePath: base }),
  { posts: memberPosts, userId: user.id },
  team.id,
  [channelId, dm.id],
  closedPost.id,
  version,
  (enabled, collapsedThreads) =>
    fetch(`${base}/api/v4/config/patch`, {
      method: "PUT",
      headers: { ...authorization, "Content-Type": "application/json" },
      body: JSON.stringify({
        ServiceSettings: {
          ThreadAutoFollow: enabled,
          CollapsedThreads: collapsedThreads,
        },
      }),
    }),
);
// The earlier non-member checks use this private channel before the reader joins.
await create(`channels/${closed.id}/members`, { user_id: reader.id }, token);
const observerName = "sidebar-observer";
const observerPassword = randomBytes(24).toString("hex") + "aA7!";
const observer = await (
  await create("users", {
    username: observerName,
    email: "sidebar-observer@example.test",
    password: observerPassword,
  })
).json();
assert.equal(observer.roles, "system_user");
await create(
  `teams/${team.id}/members`,
  { team_id: team.id, user_id: observer.id },
  token,
);
const observerToken = (
  await create("users/login", {
    login_id: observerName,
    password: observerPassword,
  })
).headers.get("token");
assert.ok(observerToken);
await checkSyncedDrafts(
  base,
  version,
  create,
  { id: user.id, token },
  { id: reader.id, token: readerToken },
  { id: observer.id, token: observerToken },
  { teamId: team.id, channelId, rootId: root.id, dmId: dm.id },
);
await checkSidebarReads(
  base,
  readerToken,
  observerToken,
  reader.id,
  user.id,
  team.id,
  channelId,
  dm.id,
  closed.id,
);
console.log(
  `Mattermost ${version} verified category creation, edits, bulk channel moves, order and deletion independently of a second member’s sidebar.`,
);
const disposable = await (
  await create(
    "posts",
    { channel_id: channelId, message: "Offline root" },
    readerToken,
  )
).json();
const child = await (
  await create(
    "posts",
    { channel_id: channelId, root_id: disposable.id, message: "Offline reply" },
    readerToken,
  )
).json();
const previousPage = await readerPosts.getPostsForChannel(page);
assert.equal(
  (
    await fetch(`${base}/api/v4/posts/${disposable.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${readerToken}` },
    })
  ).status,
  200,
);
const sinceDeletion = { ...page, since: disposable.create_at - 1 };
const changed = channelHistoryPage(
  sinceDeletion,
  await readerPosts.getPostsForChannel(sinceDeletion),
);
const delta = changed.changes;
const fresh = channelPostChanges(
  channelId,
  await readerPosts.getPostsForChannel(page),
);
const earlier = channelPostChanges(channelId, previousPage);
for (const post of [disposable, child]) {
  assert.ok(changed.order.includes(post.id));
  assert.deepEqual(
    delta.find((change) => change.id === post.id),
    { kind: "remove", id: post.id, channelId },
  );
  assert.ok(fresh.every((change) => change.id !== post.id));
  assert.ok(
    earlier.some(
      (change) =>
        change.id === post.id &&
        change.kind === "save" &&
        change.message === post.message,
    ),
  );
}
console.log(
  `Mattermost ${version} verified ordinary-member root and reply removal in channel records.`,
);

const newest = await message("New post for a sparse change page");
const edit = await fetch(`${base}/api/v4/posts/${root.id}/patch`, {
  method: "PUT",
  headers: { ...authorization, "Content-Type": "application/json" },
  body: JSON.stringify({ id: root.id, message: "Edited earlier root" }),
});
assert.equal(edit.status, 200);
const sinceEdit = { channelId, since: newest.create_at - 1 };
const sparse = channelHistoryPage(
  sinceEdit,
  await posts.getPostsForChannel(sinceEdit),
);
assert.deepEqual(sparse.source, { kind: "since", since: sinceEdit.since });
assert.ok(sparse.order.includes(root.id) && sparse.order.includes(newest.id));
assert.ok(!sparse.order.includes(reply.id));
console.log(
  `Mattermost ${version} verified page origin, visible neighbors and a sparse history update.`,
);

// A failed local save must revoke only the new server session for this same user.
await verifyHistoryRefresh(
  readerPosts,
  channelId,
  root.id,
  reply.id,
  sinceEdit.since,
  sinceDeletion.since,
  [disposable.id, child.id],
);
console.log(
  `Mattermost ${version} verified the generated requests and normalized writes for all five channel history refresh operations.`,
);

// A bot may create a direct channel with its owner, so create it after the empty-directory fixture.
const bot = await (
  await create(
    "bots",
    { username: "profile-fixture-bot", display_name: "Fixture Bot" },
    token,
  )
).json();
assert.equal(typeof bot.user_id, "string");
const users = new UsersApi(session);
const profiles = await users.getUsersByIds({
  requestBody: [user.id, bot.user_id],
});
const person = profiles.find((profile) => profile.id === user.id);
const botProfile = profiles.find((profile) => profile.id === bot.user_id);
assert.ok(person && botProfile);
assert.equal(person.position, "Fixture engineer");
assert.equal(person.isBot, undefined);
assert.equal(person.remoteId, "");
assert.equal(botProfile.isBot, true);
const readerProfile = await users.getUser({ userId: reader.id });
const personLabel = channelProfile(person);
const botLabel = channelProfile(botProfile);
const readerLabel = channelProfile(readerProfile);
assert.equal(personLabel.position, "Fixture engineer");
assert.equal(personLabel.remoteUsername, "");
assert.equal(botLabel.isBot, true);
const visibleById = await loadVisibleProfiles(session, {
  ids: [user.id, reader.id, bot.user_id],
  usernames: [],
});
const visibleByName = await loadVisibleProfiles(session, {
  ids: [],
  usernames: [
    readerLabel.username,
    botLabel.username,
    username,
    "unknown-lookup-fixture",
  ],
});
const known = indexChannelProfiles(visibleById);
assert.deepEqual(known.byId, indexChannelProfiles(visibleByName).byId);
assert.deepEqual(
  known.byId,
  indexChannelProfiles([personLabel, botLabel, readerLabel]).byId,
);
assert.equal(
  conversationName(
    { kind: dm.type, name: dm.name, displayName: dm.display_name },
    user.id,
    known,
    "username",
    "en",
  ),
  readerLogin.login_id,
);
const group = await (
  await create("channels/group", [user.id, reader.id, bot.user_id], token)
).json();
assert.equal(group.type, "G");
const groupReader = new Configuration({
  basePath: base,
  accessToken: readerToken,
});
const outsider = new Configuration({
  basePath: base,
  accessToken: observerToken,
});
for (const groupTeam of [team, emptyTeam]) {
  for (const knownId of [undefined, group.id]) {
    const linked = await readGroupLinkDestination(
      groupReader,
      reader.id,
      groupTeam.name,
      group.name,
      knownId,
    );
    assert.ok(linked.kind === "group");
    assert.equal(linked.team.id, groupTeam.id);
    assert.equal(linked.channelId, group.id);
  }
}
await checkChannelFavorites(
  groupReader,
  reader.id,
  team.id,
  emptyTeam.id,
  channelId,
  dm.id,
  group.id,
);
console.log(
  `Mattermost ${version} verified favorite and unfavorite for a channel, DM, and the same group in two teams.`,
);
assert.deepEqual(
  await readGroupLinkDestination(outsider, observer.id, team.name, group.name),
  { kind: "unavailable" },
);
const groupRoot = await (
  await create(
    "posts",
    { channel_id: group.id, message: "Group root" },
    readerToken,
  )
).json();
const groupReply = await (
  await create(
    "posts",
    { channel_id: group.id, root_id: groupRoot.id, message: "Group reply" },
    readerToken,
  )
).json();
await checkGroupLink(
  groupReader,
  reader.id,
  emptyTeam,
  group,
  groupReply.id,
  groupRoot.id,
  root.id,
);
console.log(
  `Mattermost ${version} opened a linked group reply in its addressed team and rejected a post from another channel.`,
);
await checkDirectConversationLink(
  groupReader,
  reader.id,
  emptyTeam,
  { id: user.id, username },
  dm.id,
  dmPost.id,
  { id: observer.id, username: observerName },
  groupReply.id,
);
console.log(
  `Mattermost ${version} verified a known personal link, a foreign message, a new conversation and a link to oneself.`,
);

// Mattermost reserves real group hashes even in the separate namespace of a team.
assert.match(group.name, /^[a-f0-9]{40}$/u);
const duplicateGroupName = await fetch(`${base}/api/v4/channels`, {
  method: "POST",
  headers: { ...authorization, "Content-Type": "application/json" },
  body: JSON.stringify({
    team_id: team.id,
    name: group.name,
    display_name: "Same name as group",
    type: "O",
  }),
});
assert.equal(duplicateGroupName.status, 400);
assert.equal(
  (await duplicateGroupName.json()).id,
  "model.channel.is_valid.name.app_error",
);
assert.deepEqual(
  await readGroupLinkDestination(
    groupReader,
    reader.id,
    team.name,
    "missing-".padEnd(40, "m"),
  ),
  { kind: "unavailable" },
);
const groupLikeName = "ordinary-".padEnd(40, "g");
await create(
  "channels",
  {
    team_id: team.id,
    name: groupLikeName,
    display_name: "Regular team channel",
    type: "O",
  },
  token,
);
assert.deepEqual(
  await readGroupLinkDestination(
    groupReader,
    reader.id,
    team.name,
    groupLikeName,
  ),
  { kind: "unavailable" },
);
console.log(
  `Mattermost ${version} resolved the same existing group in two teams, denied an outsider and kept an ordinary channel distinct.`,
);

const knownDirect = await (
  await create("channels/direct", [reader.id, observer.id], readerToken)
).json();
const knownGroup = await (
  await create("channels/group", [reader.id, observer.id, user.id], readerToken)
).json();
await checkKnownConversationVisibility(
  {
    config: new Configuration({ basePath: base, accessToken: readerToken }),
    id: reader.id,
  },
  {
    config: new Configuration({ basePath: base, accessToken: observerToken }),
    id: observer.id,
  },
  team.id,
  knownDirect.id,
  knownGroup.id,
  version,
);
const sidebarReadToken = (await create("users/login", readerLogin)).headers.get(
  "token",
);
assert.ok(sidebarReadToken && sidebarReadToken !== readerToken);
await checkSidebarDisplaySettings(
  {
    write: new Configuration({ basePath: base, accessToken: readerToken }),
    read: new Configuration({ basePath: base, accessToken: sidebarReadToken }),
    id: reader.id,
  },
  {
    config: new Configuration({ basePath: base, accessToken: observerToken }),
    id: observer.id,
  },
  [team.id, emptyTeam.id],
  knownGroup.id,
  version,
);
await checkFormattingBarPreferences(
  {
    write: new Configuration({ basePath: base, accessToken: readerToken }),
    read: new Configuration({ basePath: base, accessToken: sidebarReadToken }),
    id: reader.id,
  },
  {
    config: new Configuration({ basePath: base, accessToken: observerToken }),
    id: observer.id,
  },
  version,
);
await checkAccountEmojiTone(
  {
    write: new Configuration({ basePath: base, accessToken: readerToken }),
    read: new Configuration({ basePath: base, accessToken: sidebarReadToken }),
    id: reader.id,
  },
  {
    config: new Configuration({ basePath: base, accessToken: observerToken }),
    id: observer.id,
  },
  version,
);
for (const [source, expectedTeam, expectedName] of [
  [channel, team.id, channel.displayName],
  [dm, "", dm.display_name],
  [group, "", group.display_name],
] as const) {
  const found = await readChannelIdentity(closedReader, source.id);
  assert.equal(found.id, source.id);
  assert.equal(found.kind, source.type);
  assert.equal(found.displayName, expectedName);
  assert.equal(found.name, source.name);
  assert.equal(found.teamId, expectedTeam);
  assert.equal(found.deleteAt, 0);
}
const ordinaryChannel = await closedReader.getChannel({
  channelId: channel.id,
});
assert.equal(
  ordinaryChannel.discoverable,
  version === "12.1.0" ? false : undefined,
);
const requestable = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "accessible-by-request",
      display_name: "Accessible by request",
      type: "P",
      discoverable: true,
    },
    token,
  )
).json();
const ownerChannel = await new ChannelsApi(session).getChannel({
  channelId: requestable.id,
});
assert.equal(
  ownerChannel.discoverable,
  version === "12.1.0" ? true : undefined,
);
if (version === "12.1.0") {
  const visible = await closedReader.getChannel({ channelId: requestable.id });
  assert.equal(visible.id, requestable.id);
  assert.equal(visible.discoverable, true);
} else {
  await assert.rejects(
    closedReader.getChannel({ channelId: requestable.id }),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 403,
  );
}
const target = { channelId: requestable.id };
async function joinFailure(operation: Promise<unknown>, status: number) {
  const result = await operation.catch((error: unknown) => error);
  assert.ok(result instanceof ResponseError);
  assert.equal(result.response.status, status);
  return result.response;
}
if (version === "12.1.0") {
  const loggedOut = new ChannelsApi(new Configuration({ basePath: base }));
  await joinFailure(loggedOut.getMyChannelJoinRequest(target), 401);
  assert.equal(
    await (
      await joinFailure(closedReader.getMyChannelJoinRequest(target), 404)
    ).text(),
    "",
  );
  const forbidden = await joinFailure(
    closedReader.submitChannelJoinRequest({
      channelId: closed.id,
      submitChannelJoinRequestRequest: {},
    }),
    403,
  );
  assert.equal(
    (await forbidden.json()).id,
    "api.channel.discoverable_join_request.not_discoverable.app_error",
  );
  const message = "🧭".repeat(500);
  await joinFailure(
    closedReader.submitChannelJoinRequest({
      ...target,
      submitChannelJoinRequestRequest: { message: message + "🧭" },
    }),
    400,
  );
  const submit = () =>
    closedReader.submitChannelJoinRequest({
      ...target,
      submitChannelJoinRequestRequest: { message },
    });
  const submitted = await submit();
  assert.ok(submitted.status === "pending");
  assert.equal(submitted.channelId, target.channelId);
  assert.equal(submitted.userId, reader.id);
  assert.equal(submitted.message, message);
  assert.deepEqual(
    await closedReader.getMyChannelJoinRequest(target),
    submitted,
  );
  assert.deepEqual(await submit(), submitted);
  const owner = new ChannelsApi(session);
  assert.equal(
    await (
      await joinFailure(owner.getMyChannelJoinRequest(target), 404)
    ).text(),
    "",
  );
  const otherWithdrawal = await joinFailure(
    owner.withdrawMyChannelJoinRequest(target),
    404,
  );
  assert.equal(
    (await otherWithdrawal.json()).id,
    "app.channel.join_request.not_found.app_error",
  );
  assert.deepEqual(
    await closedReader.getMyChannelJoinRequest(target),
    submitted,
  );
  await joinFailure(readerPosts.getPostsForChannel(target), 403);
  const pendingMemberships = await closedReader.getChannelMembersForUser({
    teamId: team.id,
    userId: "me",
  });
  assert.ok(
    !pendingMemberships.some((row) => row.channelId === target.channelId),
  );
  const withdrawn = await closedReader.withdrawMyChannelJoinRequest(target);
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal(withdrawn.id, submitted.id);
  assert.equal(withdrawn.message, "");
  assert.equal(
    await (
      await joinFailure(closedReader.getMyChannelJoinRequest(target), 404)
    ).text(),
    "",
  );
  const absentWithdrawal = await joinFailure(
    closedReader.withdrawMyChannelJoinRequest(target),
    404,
  );
  assert.equal(
    (await absentWithdrawal.json()).id,
    "app.channel.join_request.not_found.app_error",
  );
  console.log(
    `Mattermost ${version} verified discovery and the signed own request lifecycle, including private history, a second account and 500 Unicode code points.`,
  );
} else {
  for (const operation of [
    () => closedReader.getMyChannelJoinRequest(target),
    () =>
      closedReader.submitChannelJoinRequest({
        ...target,
        submitChannelJoinRequestRequest: {},
      }),
    () => closedReader.withdrawMyChannelJoinRequest(target),
  ]) {
    const missing = await joinFailure(operation(), 404);
    assert.equal((await missing.json()).id, "api.context.404.app_error");
  }
  console.log(
    `Mattermost ${version} verified that all three own join request methods are unavailable.`,
  );
}
await checkOwnChannelJoinRequests(
  version,
  target.channelId,
  {
    config: new Configuration({ basePath: base, accessToken: readerToken }),
    id: reader.id,
  },
  { config: session, id: user.id },
);
const admission = await readNamedChannelDestination(
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  team.name,
  requestable.name,
);
if (version === "12.1.0") {
  assert.equal(admission.kind, "channel");
  assert.equal(admission.channel.id, requestable.id);
  assert.equal(admission.channel.membership, "absent");
  assert.equal(admission.channel.privateAdmission, "request");
} else {
  assert.equal(admission.kind, "unavailable");
}
await checkRequestLink(
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  team.name,
  requestable.name,
  version,
);
const membershipsAfterPreview = await closedReader.getChannelMembersForUser({
  teamId: team.id,
  userId: "me",
});
assert.ok(
  !membershipsAfterPreview.some((row) => row.channelId === requestable.id),
);
console.log(
  `Mattermost ${version} verified signed metadata for one channel, DM and group, and the three expected HTTP errors.`,
);
// The second channel's literal name is the first channel's server-assigned ID.
const collision = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: channel.id,
      display_name: "Literal channel name",
      type: "O",
    },
    token,
  )
).json();
assert.notEqual(collision.id, channel.id);
const hidden = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "hidden-link-address",
      display_name: "Hidden link address",
      type: "P",
    },
    token,
  )
).json();
const classify = async (
  identifier: string,
  status?: number,
  knownName?: string,
) => {
  const requests: [string, number][] = [];
  const target = parseChannelsLink(
    base,
    `${base}/${team.name}/channels/${identifier}`,
  );
  assert.equal(target?.kind, "conversation");
  const destination = await resolveConversationIdentifier(
    new Configuration({
      basePath: base,
      accessToken: readerToken,
      fetchApi: async (input, init) => {
        const request = new Request(input, init);
        assert.equal(request.method, "GET");
        const reply = await fetch(request);
        requests.push([request.url, reply.status]);
        return reply;
      },
    }),
    reader.id,
    target,
    knownName
      ? {
          serverUrl: base,
          userId: reader.id,
          team: team.name,
          name: knownName,
          kind: "O",
        }
      : undefined,
  );
  assert.deepEqual(
    requests,
    status === undefined
      ? []
      : [[`${base}/api/v4/channels/${identifier}`, status]],
  );
  return destination;
};
assert.deepEqual(await classify(channel.id, 200), {
  kind: "channel-id",
  id: channel.id,
  teamId: team.id,
  name: channel.name,
});
assert.deepEqual(await classify(channel.id, undefined, collision.name), {
  kind: "channel-name",
  name: collision.name,
});
const uppercase = await classify(channel.id.toUpperCase(), 404, collision.name);
assert.equal(uppercase.kind, "channel-name");
assert.equal(uppercase.name, collision.name);
assert.equal(
  (
    await closedReader.getChannelByNameForTeamName({
      teamName: team.name,
      channelName: uppercase.name,
    })
  ).id,
  collision.id,
);
assert.deepEqual(await classify(hidden.id, 403), { kind: "unavailable" });
assert.deepEqual(await classify(dm.id, 200), {
  kind: "user-id",
  id: user.id,
  channelId: dm.id,
});
assert.deepEqual(await classify(group.id, 200), {
  kind: "group-name",
  name: group.name,
  id: group.id,
});
assert.deepEqual(await classify("q".repeat(26), 404), {
  kind: "channel-name",
  name: "q".repeat(26),
});
console.log(
  `Mattermost ${version} verified the exact channel ID/name collision, GET count and 403/404 decisions, and resolved DM and group IDs.`,
);
const groupName = {
  kind: group.type,
  name: group.name,
  displayName: group.display_name,
};
assert.deepEqual(
  new Set(group.display_name.split(", ")),
  new Set([username, readerLabel.username, botLabel.username]),
);
assert.equal(
  conversationName(groupName, user.id, known, "username", "en"),
  [readerLabel.username, botLabel.username].sort().join(", "),
);
assert.equal(
  conversationName(
    groupName,
    user.id,
    indexChannelProfiles([personLabel]),
    "username",
    "en",
  ),
  group.display_name,
);
console.log(
  `Mattermost ${version} verified local user position and bot identity through generated profile reads.`,
);
await checkExactProfileReads(
  base,
  token,
  readerToken,
  { id: user.id, username, email: user.email },
  version,
);
await checkOwnProfileFields(
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  version,
);
await checkProfileReads(
  base,
  users,
  { id: user.id, username },
  { id: bot.user_id, username: bot.username },
  version,
);
await checkTeamIcon(
  version,
  session,
  token,
  { id: reader.id, token: readerToken },
  observerToken,
  create,
);

await checkPostMutations(base, posts, readerPosts, channelId, user.id, version);
const webhookRoom = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "webhook-origin",
      display_name: "Webhook origin",
      type: "O",
    },
    token,
  )
).json();
await checkPostWebhookOrigin(
  base,
  token,
  posts,
  webhookRoom.id,
  user.id,
  version,
);
await create(
  `channels/${webhookRoom.id}/members`,
  { user_id: reader.id },
  token,
);
await checkPostAttributionPriority(
  base,
  token,
  readerPosts,
  webhookRoom.id,
  reader.id,
  version,
);

const priorityChannel = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "priority-publish",
      display_name: "Priority publish",
      type: "P",
    },
    token,
  )
).json();
for (const member of [reader, observer])
  await create(
    `channels/${priorityChannel.id}/members`,
    { user_id: member.id },
    token,
  );
await checkPublishedPostPriority(
  base,
  token,
  readerToken,
  priorityChannel.id,
  { id: observer.id, username: observer.username },
  [user.id, reader.id, observer.id],
  version,
);
await checkCommands(session, team.id, channelId, version);
assert.ok(!reader.roles.split(" ").includes("system_admin"));
await checkPostAcknowledgementRefusals(
  base,
  { userId: reader.id, token: readerToken },
  { postId: image.id, channelId },
  version,
);
await checkScheduleRefusals(
  base,
  token,
  { token: readerToken, userId: reader.id },
  { channelId, teamId: team.id },
  version,
);
// A self-join avoids the membership notification produced when somebody adds the reader.
const mentionRoom = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "mention-text",
      display_name: "Mention text",
      type: "O",
    },
    token,
  )
).json();
await create(
  `channels/${mentionRoom.id}/members`,
  { user_id: reader.id },
  readerToken,
);
await checkMentionText(
  posts,
  closedReader,
  mentionRoom.id,
  readerLogin.login_id,
);
console.log(
  `Mattermost ${version} verified channel mentions against a second member’s counters.`,
);
const receiptRoom = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "delivery-attempt",
      display_name: "Delivery attempt",
      type: "P",
    },
    token,
  )
).json();
await create(
  `channels/${receiptRoom.id}/members`,
  { user_id: reader.id },
  token,
);
await checkPreviouslyAcceptedPost(
  readerPosts,
  posts,
  receiptRoom.id,
  reader.id,
  () =>
    fetch(`${base}/api/v4/channels/${receiptRoom.id}/members/${reader.id}`, {
      method: "DELETE",
      headers: authorization,
    }),
  version,
);

await checkTeamChannelSearch(
  base,
  create,
  token,
  { id: reader.id, token: readerToken },
  version,
);
await checkSearchScopePolicy(base, token, readerToken, version);
await checkChannelUploadPolicy(
  base,
  token,
  { id: reader.id, token: readerToken },
  team.id,
  { P: closed.id, D: knownDirect.id, G: knownGroup.id },
  version,
);
await checkEventConfiguration(base, token, readerToken, version);
await checkPostEditWindow(base, token, readerToken);
await checkGuestTagPolicy(base, token, readerToken);
await checkMobileFilePolicy(base, token, readerToken);
await checkPresencePolicy(base, token, readerToken, reader.id);
await checkCustomUserStatus(base, { id: user.id, token }, readerToken);
console.log(
  `Mattermost ${version} verified a signed read of a custom status and its removal.`,
);
await checkReactionLimit(base, token, user.id, readerToken, channelId);
console.log(
  `Mattermost ${version} verified the signed reaction limit against adding a new emoji name.`,
);

await checkMentionLimit(
  base,
  token,
  closedReader,
  posts,
  channelId,
  readerLogin.login_id,
);
console.log(
  `Mattermost ${version} verified the channel notification limit against real member counts.`,
);

await checkCustomEmojiLookup(base, token, user.id, readerToken);
console.log(
  `Mattermost ${version} verified exact custom emoji lookup, case sensitivity and disabled configuration.`,
);

await checkPostReactions(
  base,
  token,
  session,
  user.id,
  { userId: reader.id, token: readerToken },
  channelId,
);
await checkThreadSummary(memberPosts, readerPosts, channelId);
console.log(
  `Mattermost ${version} verified empty and populated reaction lists and Post.hasReactions in channel and thread history.`,
);

await checkEventStream(
  base,
  readerToken,
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  team.id,
  channelId,
  memberPosts,
  token,
  user.id,
);
console.log(
  `Mattermost ${version} verified two-way root, reply, edit and zero-delete_at deletion in open CRT and flat readers, a private command reply and replay after reconnect.`,
);

await checkChannelMembershipEvents(
  base,
  team.id,
  { id: reader.id, token: readerToken },
  { id: observer.id, token: observerToken },
  create,
  version,
);

await checkChannelPrivacy(
  base,
  team.id,
  channelId,
  session,
  { id: reader.id, token: readerToken },
  observerToken,
  version,
);

const rolesFixtureTeam = await (
  await create(
    "teams",
    {
      name: "team-roles-contract",
      display_name: "Team roles contract",
      type: "I",
    },
    token,
  )
).json();
assert.ok(rolesFixtureTeam.id);
await checkTeamMemberRoles(
  session,
  new Configuration({ basePath: base, accessToken: readerToken }),
  rolesFixtureTeam.id,
  reader.id,
  token,
  user.id,
  observer.id,
  version,
);
await checkTeamInviteLink(
  session,
  new Configuration({ basePath: base, accessToken: readerToken }),
  new Configuration({ basePath: base, accessToken: observerToken }),
  rolesFixtureTeam.id,
  token,
  version,
);
const profileFixtureTeam = await (
  await create(
    "teams",
    {
      name: "team-profile-contract",
      display_name: "Team profile contract",
      description: "Team resources and contacts",
      type: "I",
      allow_open_invite: true,
    },
    token,
  )
).json();
assert.ok(profileFixtureTeam.id);
await create(
  `teams/${profileFixtureTeam.id}/members`,
  { team_id: profileFixtureTeam.id, user_id: reader.id },
  token,
);
const foreignProfileTeam = await (
  await create(
    "teams",
    {
      name: "other-team-profile-contract",
      display_name: "Other team profile contract",
      type: "I",
    },
    token,
  )
).json();
assert.ok(foreignProfileTeam.id);
await checkTeamProfile(
  session,
  new Configuration({ basePath: base, accessToken: readerToken }),
  profileFixtureTeam.id,
  foreignProfileTeam.id,
  token,
  version,
);
await checkTeamEmailInvite(
  session,
  new Configuration({ basePath: base, accessToken: observerToken }),
  rolesFixtureTeam.id,
  token,
  version,
);
const guestFixtureChannel = (
  await new ChannelsApi(session).getChannelsForTeamForUser({
    userId: "me",
    teamId: rolesFixtureTeam.id,
  })
).find((candidate) => candidate.name === "town-square");
assert.ok(guestFixtureChannel?.id);
await checkTeamGuestInvite(
  session,
  rolesFixtureTeam.id,
  guestFixtureChannel.id,
  version,
);
await checkTeamMemberAddition(
  session,
  {
    config: new Configuration({ basePath: base, accessToken: otherSaverToken }),
    userId: otherSaver.id,
  },
  rolesFixtureTeam.id,
  { id: observer.id, username: observerName },
  user.id,
  version,
);

// Two ordinary users share a previously empty team and a new DM. Existing
// thread subscriptions in the main fixture cannot change these page boundaries.
await create(
  `teams/${emptyTeam.id}/members`,
  { team_id: emptyTeam.id, user_id: otherSaver.id },
  readerToken,
);
const threadReader = new Configuration({
  basePath: base,
  accessToken: otherSaverToken,
});
const threadRoom = (
  await new ChannelsApi(threadReader).getChannelsForTeamForUser({
    userId: "me",
    teamId: emptyTeam.id,
  })
).find((c) => c.name === "town-square");
assert.ok(threadRoom?.id);
const threadDirect = await (
  await create("channels/direct", [reader.id, otherSaver.id], readerToken)
).json();
await checkThreadList(
  { session: threadReader, username: otherSaverName },
  { posts: readerPosts, id: reader.id, username: readerLogin.login_id },
  new Configuration({ basePath: base }),
  emptyTeam.id,
  threadRoom.id,
  threadDirect.id,
  version,
);
await checkThreadPageTies(
  new Configuration({ basePath: base, accessToken: readerToken }),
  team.id,
  message,
  version,
);
await checkEventActions(
  base,
  emptyTeam.id,
  threadRoom.id,
  { token: otherSaverToken, id: otherSaver.id },
  { token: readerToken, id: reader.id },
  create,
  version,
);

await checkSavedPageBoundary(
  base,
  { id: reader.id, token: readerToken },
  dm.id,
  version,
);

const traversalRoom = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "result-walk",
      display_name: "Result walk",
      type: "P",
    },
    token,
  )
).json();
await checkResultTraversal(
  session,
  team.id,
  traversalRoom.id,
  {
    id: otherSaver.id,
    config: new Configuration({ basePath: base, accessToken: otherSaverToken }),
  },
  {
    id: reader.id,
    config: new Configuration({ basePath: base, accessToken: readerToken }),
  },
);
console.log(
  `Mattermost ${version} traversed two signed pinned results and denied the next step and return after membership removal.`,
);

const readerReadState = accountChannelReadState(
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  (run) => run(),
);
const ownerChannels = new ChannelsApi(session);
const ownerMember = await ownerChannels.getChannelMember({
  channelId: dm.id,
  userId: "me",
});
const dmUnread = await readerReadState.markPostUnread(dm.id, dmPost.id);
assert.equal(dmUnread.teamId, "");
assert.equal(dmUnread.userId, reader.id);
assert.equal(dmUnread.channelId, dm.id);
assert.equal(dmUnread.lastViewedAt, dmPost.create_at - 1);
assert.deepEqual(
  await ownerChannels.getChannelMember({ channelId: dm.id, userId: "me" }),
  ownerMember,
);
assert.equal(
  (await readerReadState.markPostUnread(closed.id, closedPost.id)).teamId,
  team.id,
);

await checkFocusedConversation(memberPosts, readerPosts, closed.id, () =>
  new ChannelsApi(session).removeUserFromChannel({
    channelId: closed.id,
    userId: reader.id,
  }),
);
await assert.rejects(
  readerReadState.markPostUnread(closed.id, closedPost.id),
  (error: unknown) =>
    error instanceof ResponseError && error.response.status === 403,
);
console.log(
  `Mattermost ${version} verified personal unread markers in a direct conversation and a private channel before and after membership removal.`,
);
console.log(
  `Mattermost ${version} verified focused channel windows for roots and a reply beyond the first thread page, including subsequent loss of channel access.`,
);

// Both ordinary participants also need a shared channel in another team.
await create(
  `teams/${team.id}/members`,
  { team_id: team.id, user_id: otherSaver.id },
  token,
);
await checkThreadReadState(
  threadReader,
  otherSaverName,
  new Configuration({ basePath: base, accessToken: readerToken }),
  readerLogin.login_id,
  { teamId: emptyTeam.id, channelId: threadRoom.id, directId: threadDirect.id },
  { teamId: team.id, channelId },
  version,
);

await checkThreadUnreadPost(
  threadReader,
  otherSaverName,
  new Configuration({ basePath: base, accessToken: readerToken }),
  emptyTeam.id,
  [threadRoom.id, threadDirect.id],
  version,
  { teamId: team.id, seed: message },
);

await checkReadStateEvents(
  base,
  version,
  token,
  { id: reader.id, token: readerToken, secondToken: sidebarReadToken },
  { id: otherSaver.id, token: otherSaverToken },
  emptyTeam.id,
  threadRoom.id,
  threadDirect.id,
);

const hiddenSaved = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "saved-page-private",
      display_name: "Saved page private",
      type: "P",
    },
    readerToken,
  )
).json();
await create(
  `channels/${hiddenSaved.id}/members`,
  { user_id: otherSaver.id },
  readerToken,
);
await checkSparseSavedPages(
  base,
  token,
  { id: otherSaver.id, token: otherSaverToken },
  readerToken,
  team.id,
  channelId,
  hiddenSaved.id,
  version,
);

await checkPrivateRoster(
  base,
  create,
  token,
  { id: reader.id, token: readerToken },
  user.id,
  { id: otherSaver.id, token: otherSaverToken },
  team.id,
  version,
);

const secondLogin = await create("users/login", {
  login_id: username,
  password,
});
assert.equal(secondLogin.status, 200);
assert.equal((await secondLogin.json()).id, user.id);
const secondToken = secondLogin.headers.get("token");
assert.ok(secondToken && secondToken !== token, "Expected a distinct session");
const secondAuthorization = { Authorization: `Bearer ${secondToken}` };
const secondLogout = await fetch(`${base}/api/v4/users/logout`, {
  method: "POST",
  headers: secondAuthorization,
});
assert.equal(secondLogout.status, 200);
assert.equal((await secondLogout.json()).status, "OK");
assert.equal(
  (await fetch(`${base}/api/v4/users/me`, { headers: secondAuthorization }))
    .status,
  401,
);
const previous = await fetch(`${base}/api/v4/users/me`, {
  headers: authorization,
});
assert.equal(previous.status, 200);
assert.equal((await previous.json()).id, user.id);
// The earlier membership, saved-post, and mention-count checks rely on their original readers.
await create(
  `teams/${team.id}/members`,
  { team_id: team.id, user_id: otherSaver.id },
  token,
);
await checkPostEditHistory(
  readerPosts,
  new PostsApi(
    new Configuration({ basePath: base, accessToken: otherSaverToken }),
  ),
  anonymous,
  reader.id,
  channelId,
  version,
  await Promise.all(
    ["before", "keep", "added", "moderation"].map((name) =>
      uploadFixtureFile(
        base,
        { Authorization: `Bearer ${readerToken}` },
        channelId,
        `${name}.txt`,
        name,
      ),
    ),
  ),
  { moderator: posts, moderatorId: user.id, peerId: otherSaver.id },
);
// Both participants act under their ordinary user sessions in a shared direct channel.
const collectionPost = await (
  await create(
    "posts",
    { channel_id: threadDirect.id, message: "Collection permissions" },
    readerToken,
  )
).json();
await readerPosts.pinPost({ postId: collectionPost.id });
await checkCollectionActions(
  new Configuration({ basePath: base, accessToken: readerToken }),
  new Configuration({ basePath: base, accessToken: otherSaverToken }),
  reader.id,
  otherSaver.id,
  threadDirect.id,
  collectionPost.id,
  closedPost.id,
  version,
);
// The focused-history check already removed this reader from the private channel.
await checkFileContent(session, authorization, readerToken, closed.id, () =>
  create(`channels/${closed.id}/members`, { user_id: reader.id }, token),
);
console.log(
  `Mattermost ${version} verified attachment representations, ranges and channel access.`,
);
await checkPublishedPostDocument(readerPosts, base, channelId, version);
await checkTeamChannelChanges(
  new Configuration({ basePath: base, accessToken: readerToken }),
  new Configuration({ basePath: base, accessToken: otherSaverToken }),
  new Configuration({ basePath: base }),
  team.id,
  version,
);
await checkChannelArchive(
  base,
  create,
  { id: reader.id, token: readerToken },
  { id: otherSaver.id, token: otherSaverToken },
  token,
  version,
);
await checkIntegrationCards(
  base,
  (body) => create("posts/ephemeral", body, token),
  { ...reader, token: readerToken },
  team.id,
  channelId,
  version,
);
const conversationPeers: string[] = [observer.id, otherSaver.id, user.id];
for (let i = conversationPeers.length; i < 8; i++) {
  const name = `conversation-peer-${i}`;
  const peer = await (
    await create("users", {
      username: name,
      email: `${name}@example.test`,
      password: `${randomBytes(24).toString("hex")}aA7!`,
    })
  ).json();
  assert.equal(peer.roles, "system_user");
  conversationPeers.push(peer.id);
}
assert.equal(reader.roles, "system_user");
await checkConversationCreation(
  base,
  readerToken,
  reader.id,
  conversationPeers,
  version,
);
const closedDirectoryTeam = await (
  await create(
    "teams",
    {
      name: "private-directory",
      display_name: "Private recipient directory",
      type: "I",
    },
    token,
  )
).json();
const outsideDirectoryUserId = conversationPeers[3];
await checkRecipientDirectory(
  base,
  readerToken,
  team.id,
  closedDirectoryTeam.id,
  reader,
  { id: outsideDirectoryUserId, username: "conversation-peer-3" },
  async () => {
    const teamJoin = await create(
      `teams/${team.id}/members`,
      { team_id: team.id, user_id: outsideDirectoryUserId },
      token,
    );
    assert.equal(teamJoin.status, 201);
    const candidateChannel = await new ChannelsApi(session).createChannel({
      createChannelRequest: {
        teamId: team.id,
        type: "O",
        name: "inactive-member-candidate",
        displayName: "Inactive member candidate",
      },
    });
    assert.ok(candidateChannel.id);
    const address = candidateChannel.id;
    const candidates = () =>
      readChannelMemberCandidates(session, team.id, address, {
        kind: "page",
        page: 0,
      });
    assert.ok(
      (await candidates()).profiles.some(
        ({ id }) => id === outsideDirectoryUserId,
      ),
    );
    const result = await fetch(
      `${base}/api/v4/users/${outsideDirectoryUserId}/active`,
      {
        method: "PUT",
        headers: { ...authorization, "Content-Type": "application/json" },
        body: JSON.stringify({ active: false }),
      },
    );
    assert.equal(result.status, 200);
    assert.ok(
      !(await candidates()).profiles.some(
        ({ id }) => id === outsideDirectoryUserId,
      ),
    );
    const signedMissing = await readChannelMemberState(
      new ChannelsApi(session),
      {
        channelId: address,
        userId: outsideDirectoryUserId,
      },
    );
    assert.deepEqual(signedMissing, { kind: "absent" });
  },
  version,
);
await checkNamedRoutes(
  session,
  new Configuration({ basePath: base, accessToken: readerToken }),
  reader.id,
  team,
  extraTeam,
  joinable,
  (route, body) => create(route, body, token),
  (id) =>
    fetch(`${base}/api/v4/channels/${id}`, {
      method: "DELETE",
      headers: authorization,
    }),
);
console.log(
  `Mattermost ${version} verified team and channel names before and after invitation and archive.`,
);
const memberDirectoryChannel = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "roster-role-order",
      display_name: "Roster role order",
      type: "P",
    },
    token,
  )
).json();
await create(
  `channels/${memberDirectoryChannel.id}/members`,
  { user_id: reader.id },
  token,
);
await checkChannelMemberRoles(
  base,
  readerToken,
  memberDirectoryChannel.id,
  user.id,
  reader.id,
  observer,
);
console.log(
  `Mattermost ${version} verified admin-first role order and excluded an existing outside profile from private channel search.`,
);
const fileRoom = await (
  await create(
    "channels",
    {
      team_id: team.id,
      name: "account-post-files",
      display_name: "Account post files",
      type: "P",
    },
    readerToken,
  )
).json();
await create(
  `channels/${fileRoom.id}/members`,
  { user_id: otherSaver.id },
  readerToken,
);
await checkAccountPostFiles(
  base,
  fileRoom.id,
  readerToken,
  otherSaverToken,
  otherSaver.id,
  version,
);
await checkThreadObservation(
  { session: threadReader, username: otherSaverName },
  {
    session: new Configuration({ basePath: base, accessToken: readerToken }),
    id: reader.id,
    username: readerLogin.login_id,
  },
  new Configuration({ basePath: base, accessToken: observerToken }),
  [
    { teamId: team.id, channelId: hiddenSaved.id, direct: false },
    { teamId: emptyTeam.id, channelId: threadDirect.id, direct: true },
  ],
  version,
);
await checkChannelAutocomplete(base, token, version, create);
await allowFixtureBrowserSignIn(base, token);
const logout = await fetch(`${base}/api/v4/users/logout`, {
  method: "POST",
  headers: authorization,
});
assert.equal(logout.status, 200);
assert.equal((await logout.json()).status, "OK");
assert.equal(
  (await fetch(`${base}/api/v4/users/me`, { headers: authorization })).status,
  401,
);
console.log(
  `Mattermost ${version} verified native Login and Logout, including independent sessions for the same account.`,
);
console.log(
  `Mattermost ${version} verified plain and collapsed history, thread participants, image dimensions and anonymous HTTP 401.`,
);

await checkBrowserSignIn(base, version, {
  username,
  password,
  email: user.email,
  id: user.id,
});
