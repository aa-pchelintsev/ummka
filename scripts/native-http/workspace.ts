import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json as readJson } from "node:stream/consumers";
import {
  deniedPost,
  systemChannel,
  systemClassicChannel,
  systemDirect,
  systemGroup,
  systemRequestChannel,
  systemReply as townReply,
  systemRoot as townRoot,
} from "../webview-check/link-examples.ts";
import { omittedProfileSample } from "../webview-check/profile-batch-sample.ts";
import { browserFixtureTimezone, channelViewReceipt } from "./account.ts";
import { composerFileIds } from "./composer-file-picker.ts";
import {
  emojiCatalogIds,
  emojiCatalogPng,
} from "./emoji-catalog-fixture-data.ts";
import { truncateStatusAcknowledgement } from "./own-status-write.ts";

const releaseTeam = `browser-entry-users/me/teams/${"b".repeat(26)}`;
const releaseChannelsVisit = `${releaseTeam}/channels`;
export const releaseThreadTotalsVisit = `${releaseTeam}/threads`;
export const dockSnapshotVisits = [
  releaseChannelsVisit,
  `${releaseChannelsVisit}/members`,
  `${releaseChannelsVisit}/categories`,
  releaseThreadTotalsVisit,
  "browser-entry-users/me/preferences",
  "browser-entry-users/me/teams",
  "browser-entry-users/me/teams/members",
  "live-config/client",
  "live-license/client",
  "live-channels",
  "live-members",
  "live-categories",
  "live-authors",
];

const team = "Team0123456789012345678901";
const town = "c".repeat(26);
const displaySettingReceipts = new Map([
  ["availability_status_on_posts", "post-presence-setting-write"],
  ["click_to_reply", "click-to-reply-setting-write"],
  ["render_emoticons_as_emoji", "emoticon-display-setting-write"],
]);
const townFile = "h".repeat(26);
const replyFile = "g".repeat(26);
const replyVideo = "v".repeat(26);
const earlierReplyId = "n".repeat(26);
const design = systemChannel;
const member = "f".repeat(26);
const postPresencePeer = "p".repeat(26);
const townMessage =
  "Town fixture message\n\n| Name | Score |\n| :- | -: |\n| Aurora | 17 |";
const cardEmbed = { embeds: [{ type: "message_attachment" }] };
const self = "s".repeat(26);
const directCategory = `direct_messages_${member}_${team}`;
const favoritesCategory = `favorites_${member}_${team}`;
type FixtureGroup = {
  id: string;
  name: string;
  display_name: string;
  message: string;
  postId: string;
  shown?: boolean;
  reactor?: string;
};

const townRoom = {
  id: town,
  team_id: team,
  type: "O",
  name: "town-square",
  display_name: "Town Square",
  delete_at: 0,
};
const publicRoom = {
  id: "z".repeat(26),
  team_id: team,
  name: "release-notes",
  display_name: "Release Notes",
  type: "O",
  header: "Upcoming releases",
  purpose: "Release announcements",
  delete_at: 0,
};
const quickSwitchRooms = Array.from({ length: 14 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return {
    ...townRoom,
    id: `quickswitch${number}`.padEnd(26, "0"),
    name: `quick-switch-fixture-${number}`,
    display_name: `Quick Switch fixture ${number}`,
  };
});

const category = `channels_${member}_${team}`;
const categoryPath = `users/me/teams/${team}/channels/categories`;
const customCategory = {
  id: "x".repeat(26),
  user_id: member,
  team_id: team,
  type: "custom",
  display_name: "Teams",
  sorting: "manual",
  sort_order: 1,
  muted: false,
  collapsed: false,
  channel_ids: [],
};

function latest(url: URL) {
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    page: "0",
    per_page: "60",
    skipFetchThreads: "false",
    collapsedThreads: "true",
    collapsedThreadsExtended: "false",
  });
  assert.equal(url.searchParams.size, 5);
}
type FixtureChannelPage = {
  order: string[];
  posts: Record<string, { update_at: number; [key: string]: unknown }>;
  [key: string]: unknown;
};

export function fixtureChannelPosts(url: URL, page: FixtureChannelPage) {
  const since = url.searchParams.get("since");
  if (since === null) {
    latest(url);
    return page;
  }
  assert.match(since, /^[1-9][0-9]*$/u);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    since,
    skipFetchThreads: "true",
    collapsedThreads: "false",
    collapsedThreadsExtended: "false",
  });
  const order = page.order.filter(
    (id) => page.posts[id].update_at > Number(since),
  );
  return {
    ...page,
    order,
    posts: Object.fromEntries(order.map((id) => [id, page.posts[id]])),
  };
}

function postList(
  channelId: string,
  userId: string,
  message: string,
  id = channelId === town
    ? townRoot
    : channelId === self
      ? "personalnote".padEnd(26, "0")
      : "y".repeat(26),
) {
  return {
    order: [id],
    posts: {
      [id]: {
        id,
        channel_id: channelId,
        user_id: userId,
        create_at: 560,
        update_at: 560,
        edit_at: 0,
        delete_at: 0,
        root_id: "",
        message,
        type: "",
        hashtags: "",
        is_pinned: false,
        ...(channelId === town &&
          userId === member &&
          id === townRoot && {
            file_ids: [townFile],
            ...(message === townMessage && {
              props: {
                attachments: [
                  {
                    title: "Workspace release status",
                    text: "**Current build passed**",
                  },
                ],
              },
            }),
            metadata: {
              ...(message === townMessage && cardEmbed),
              files: [
                {
                  id: townFile,
                  name: "window-fixture.pdf",
                  size: 42,
                  mime_type: "application/pdf",
                },
              ],
            },
          }),
      },
    },
    prev_post_id: "",
    next_post_id: "",
    first_inaccessible_post_time: 0,
  };
}

export type WorkspaceFixtureState = {
  selfOpenedAt?: string;
  groupOpenedAt?: string;
  ownPresence?: "away" | "dnd";
  favoriteWrites?: number;
  customCategoryWrites?: number;
  customCategoryPresent?: boolean;
  customCategoryStaleRead?: boolean;
  customCategoryMove?: boolean;
  customCategoryDrag?: boolean;
  townFavorite?: boolean;
  checkedOwnPresence?: boolean;
  accountLanguage?: { locale: string; updatedAt: number; writes: number };
  display?: Record<string, string>;
  accountNotifications?: Record<string, string>;
  ownProfileActive?: boolean;
  customStatusActive?: boolean;
  customStatus?: Record<string, unknown>;
  ownProfile?: {
    reads: number;
    writes: number;
    nickname: string;
    lastName: string;
    position: string;
  };
  ownEarlierReply?: "lost" | "confirmed" | "deleted";
};

export async function respondToWorkspace(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  prefixedUser: string,
  restoredPosting: boolean,
  {
    joinedPublicRoom = false,
    exerciseQuickSwitch = false,
    signedEvents = false,
    systemLinks = false,
    maxFileSize = "104857600",
    acceptedThreadReply = false,
    ordinaryReadingThread = false,
    allowReactions = false,
    directoryQueryPurpose,
    browserToken = systemLinks
      ? "fixture-system-post"
      : "fixture-browser-action",
    creation,
    visible,
    groups = [],
    presencePeers = [],
  }: {
    joinedPublicRoom?: boolean;
    exerciseQuickSwitch?: boolean;
    signedEvents?: boolean;
    systemLinks?: boolean;
    maxFileSize?: string;
    acceptedThreadReply?: boolean;
    ordinaryReadingThread?: boolean;
    allowReactions?: boolean;
    directoryQueryPurpose?: string;
    browserToken?: string;
    creation?: { channel?: typeof publicRoom };
    visible?: WorkspaceFixtureState;
    groups?: readonly FixtureGroup[];
    presencePeers?: readonly string[];
  } = {},
): Promise<string | undefined> {
  function json(value: unknown, name: string, status = 200) {
    res
      .writeHead(status, { "Content-Type": "application/json" })
      .end(JSON.stringify(value));
    return name;
  }
  if (
    url.pathname === `/team/chat/api/v4/channels/${town}/posts` &&
    url.searchParams.get("per_page") === "60"
  ) {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, "Bearer fixture-prefixed-session");
    assert.equal(req.headers.cookie, undefined);
    latest(url);
    return json(
      postList(
        town,
        prefixedUser,
        `Saved fixture room message\n\nNames: @fixture @${omittedProfileSample.username}`,
      ),
      "saved-room-history",
    );
  }
  const base = "/browser-action-check/api/v4/";
  if (!url.pathname.startsWith(base)) return;
  const path = url.pathname.slice(base.length);
  if (path === "system/timezones") {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    return json(["America/New_York", "Asia/Kathmandu"], "live-timezones");
  }
  const canCheckPostPresence = visible && !systemLinks;
  if (path === "channels/members/me/view") {
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    const receipt = await channelViewReceipt(req, url);
    return json(
      receipt,
      Object.keys(receipt.last_viewed_at_times).length
        ? "channel-visit-open"
        : "channel-visit-clear",
    );
  }
  if (path === "users/autocomplete") {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    const name = url.searchParams.get("name");
    assert(name === "fixture" || name === "");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      in_team: team,
      in_channel: town,
      name,
      limit: "25",
    });
    return json(
      {
        users: [{ id: member, username: "fixture-author" }],
        out_of_channel: [{ id: self, username: "fixture-peer" }],
      },
      name ? "live-composer-mention-people" : "live-composer-mention-empty",
    );
  }
  if (
    visible?.accountNotifications &&
    (path === "users/me" || path === "users/me/patch")
  ) {
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    const props = visible.accountNotifications;
    if (path === "users/me") {
      assert.equal(req.method, "GET");
      return json(
        { id: member, notify_props: props, timezone: browserFixtureTimezone },
        "live-notification-read",
      );
    }
    assert.equal(req.method, "PUT");
    const patch = await readJson(req);
    assert.deepEqual(patch, {
      notify_props: {
        ...props,
        desktop_sound: "true",
        desktop_notification_sound: "Ripple",
      },
    });
    props.desktop_notification_sound = "Ripple";
    return json(
      { id: member, notify_props: props, timezone: browserFixtureTimezone },
      "live-notification-write",
    );
  }
  if (
    visible?.customStatusActive &&
    ["users/me", "users/me/status/custom", "users/me/preferences"].includes(
      path,
    )
  ) {
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    if (path === "users/me/preferences")
      return json([], "live-own-status-recent");
    if (path === "users/me")
      return json(
        {
          id: member,
          timezone: browserFixtureTimezone,
          username: "fixture-author",
          roles: "system_user",
          auth_service: "",
          update_at: Date.now(),
          props: { customStatus: JSON.stringify(visible.customStatus ?? {}) },
        },
        "live-own-status-read",
      );
    if (req.method === "PUT") {
      const parsed = await readJson(req);
      assert.ok(parsed && typeof parsed === "object" && !Array.isArray(parsed));
      const body = parsed as Record<string, unknown>;
      assert.equal(body.emoji, "calendar");
      assert.equal(body.text, "On duty");
      assert.equal(body.duration, "one_hour");
      assert.ok(
        typeof body.expires_at === "string" &&
          Date.parse(body.expires_at) > Date.now(),
      );
      visible.customStatus = body;
      return json({ status: "OK" }, "live-own-status-put");
    }
    assert.equal(req.method, "DELETE");
    delete visible.customStatus;
    return json({ status: "OK" }, "live-own-status-clear");
  }
  if (
    visible?.ownProfileActive &&
    (path === "users/me" || path === "users/me/patch")
  ) {
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    visible.ownProfile ??= {
      reads: 0,
      writes: 0,
      nickname: "",
      lastName: "Severova",
      position: "Backend",
    };
    const own = visible.ownProfile;
    const fields = () => ({
      id: member,
      timezone: browserFixtureTimezone,
      username: "fixture-author",
      auth_service: "",
      roles: "system_user",
      first_name: "Irina",
      last_name: own.lastName,
      nickname: own.nickname,
      position: own.position,
      update_at: 100 + own.writes,
      delete_at: 0,
    });
    if (path === "users/me") {
      assert.equal(req.method, "GET");
      own.reads++;
      return json(fields(), "live-own-profile-read");
    }
    assert.equal(req.method, "PUT");
    assert.equal(req.headers["content-type"], "application/json");
    const patch = await readJson(req);
    own.writes++;
    switch (own.writes) {
      case 1:
        assert.deepEqual(patch, { nickname: "Trail" });
        own.nickname = "Trail";
        return json(fields(), "live-own-profile-write");
      case 2:
        assert.deepEqual(patch, { last_name: "Lake", position: "" });
        own.lastName = "Lake";
        own.position = "";
        truncateStatusAcknowledgement(res);
        return "live-own-profile-lost";
      case 3:
        assert.deepEqual(patch, { last_name: "Kept draft" });
        return json(
          {
            status_code: 409,
            id: "api.user.patch_user.login_provider_attribute_set.app_error",
            message: "Localized message naming another field.",
          },
          "live-own-profile-refused",
          409,
        );
      default:
        throw Error("Unexpected extra signed profile write");
    }
  }
  if (
    visible?.accountLanguage &&
    (path === "users/me" || path === "users/me/patch")
  ) {
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    const language = visible.accountLanguage;
    if (path === "users/me/patch") {
      assert.equal(req.method, "PUT");
      const locale = ["en", "ru", "en"][language.writes];
      assert.ok(locale);
      assert.deepEqual(await readJson(req), { locale });
      language.locale = locale;
      language.updatedAt++;
      language.writes++;
    } else assert.equal(req.method, "GET");
    return json(
      {
        id: member,
        username: "fixture-author",
        timezone: browserFixtureTimezone,
        locale: language.locale,
        update_at: language.updatedAt,
      },
      path === "users/me"
        ? "live-account-language-read"
        : "live-account-language-write",
    );
  }
  if (visible && path === categoryPath && req.method === "POST") {
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    assert.deepEqual(await readJson(req), {
      user_id: member,
      team_id: team,
      display_name: customCategory.display_name,
      channel_ids: [],
    });
    assert.equal(visible.customCategoryWrites, undefined);
    visible.customCategoryWrites = 1;
    visible.customCategoryPresent = true;
    visible.customCategoryStaleRead = true;
    return json(customCategory, "live-category-create");
  }
  if (visible && path === `${categoryPath}/${customCategory.id}`) {
    assert.equal(req.method, "DELETE");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    assert.equal(visible.customCategoryWrites, 1);
    assert.equal(visible.customCategoryPresent, true);
    visible.customCategoryWrites = 2;
    visible.customCategoryPresent = false;
    visible.customCategoryMove = undefined;
    visible.customCategoryDrag = undefined;
    return json({ status: "OK" }, "live-category-delete");
  }
  const showCustom =
    visible?.customCategoryPresent && !visible.customCategoryStaleRead;
  if (
    visible?.customCategoryStaleRead &&
    path === categoryPath &&
    req.method === "GET"
  )
    visible.customCategoryStaleRead = false;

  const groupPreferences = groups
    .filter(({ shown }) => shown !== false)
    .map(({ id }) => ({
      user_id: member,
      category: "group_channel_show",
      name: id,
      value: "true",
    }));
  if (path === `files/${replyVideo}`) {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    assert.ok(match);
    const bytes = await readFile(
      new URL("./fixtures/clip.mp4", import.meta.url),
    );
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), bytes.length - 1);
    assert.ok(start <= end);
    res
      .writeHead(206, {
        "Content-Type": "video/mp4",
        "Content-Range": `bytes ${start}-${end}/${bytes.length}`,
        "Content-Length": end - start + 1,
      })
      .end(bytes.subarray(start, end + 1));
    return "published-reply-video";
  }
  if (
    path === `files/${replyFile}/preview` ||
    path === `files/${replyFile}/thumbnail` ||
    path === `files/${townFile}`
  ) {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    const pdf = path === `files/${townFile}`;
    const bytes = pdf
      ? await readFile(new URL("./fixtures/to-unicode.pdf", import.meta.url))
      : Buffer.from(emojiCatalogPng.prefix, "base64");
    res
      .writeHead(200, {
        "Content-Type": pdf ? "application/pdf" : "image/png",
        "Content-Length": bytes.length,
      })
      .end(bytes);
    return pdf ? "published-pdf-original" : "published-reply-raster";
  }
  if (
    path === "emoji" ||
    path === "emoji/search" ||
    path === `emoji/${emojiCatalogIds.wave}/image`
  ) {
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    const wave = {
      id: emojiCatalogIds.wave,
      name: "fixture_wave",
      creator_id: member,
      create_at: 1,
      update_at: 1,
      delete_at: 0,
    };
    if (path === "emoji") {
      assert.equal(req.method, "GET");
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        page: "0",
        per_page: "200",
        sort: "name",
      });
      return json(
        [wave],
        visible?.customStatusActive
          ? "status-emoji-catalog"
          : "composer-emoji-catalog",
      );
    }
    assert.equal(url.search, "");
    if (path === "emoji/search") {
      assert.equal(req.method, "POST");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), {
        term: "fixture_wave",
        prefix_only: false,
      });
      return json([wave], "composer-emoji-search");
    }
    assert.equal(req.method, "GET");
    const image = Buffer.from(emojiCatalogPng.prefix, "base64");
    res
      .writeHead(200, {
        "Cache-Control": "private, max-age=2592000",
        "Content-Type": "image/png",
        "Content-Length": image.length,
      })
      .end(image);
    return visible?.customStatusActive
      ? "status-emoji-image"
      : "composer-emoji-image";
  }
  if (
    visible &&
    path === "users/me/preferences" &&
    (req.method === "PUT" ||
      visible.selfOpenedAt ||
      visible.groupOpenedAt ||
      visible.display !== undefined)
  ) {
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    const ownRows = (id: string, stamp: string) => [
      {
        user_id: member,
        category: id === self ? "direct_channel_show" : "group_channel_show",
        name: id === self ? member : id,
        value: "true",
      },
      {
        user_id: member,
        category: "channel_open_time",
        name: id,
        value: stamp,
      },
    ];
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const rows = JSON.parse(Buffer.concat(chunks).toString());
      const name = rows[0]?.name;
      const receipt = displaySettingReceipts.get(name);
      if (receipt) {
        assert.match(rows[0].value, /^(true|false)$/u);
        assert.deepEqual(rows, [
          {
            user_id: member,
            category: "display_settings",
            name,
            value: rows[0].value,
          },
        ]);
        visible.display ??= {};
        visible.display[name] = rows[0].value;
        return json({ status: "OK" }, receipt);
      }
      const stamp = rows[1]?.value;
      assert.equal(typeof stamp, "string");
      assert.match(stamp, /^[1-9]\d+$/);
      const id = rows[1]?.name;
      assert.ok(id === self || (systemLinks && id === systemGroup.id));
      assert.deepEqual(rows, ownRows(id, stamp));
      if (id === self) {
        if (systemLinks) assert.equal(visible.selfOpenedAt, undefined);
        visible.selfOpenedAt = stamp;
      } else {
        assert.equal(visible.groupOpenedAt, undefined);
        visible.groupOpenedAt = stamp;
      }
      return json(
        { status: "OK" },
        systemLinks
          ? id === self
            ? "system-show-direct"
            : "system-show-group"
          : "live-show-personal-conversation",
      );
    }
    assert.equal(req.method, "GET");
    return json(
      [
        ...(visible.selfOpenedAt ? ownRows(self, visible.selfOpenedAt) : []),
        ...(visible.groupOpenedAt
          ? ownRows(systemGroup.id, visible.groupOpenedAt)
          : []),
        ...Object.entries(visible.display ?? {}).map(([name, value]) => ({
          user_id: member,
          category: "display_settings",
          name,
          value,
        })),
        ...groupPreferences,
      ],
      "browser-entry-users/me/preferences",
    );
  }
  if (groups.length && path === "users/me/preferences") {
    assert.equal(req.method, "GET");
    assert.equal(url.search, "");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    return json(groupPreferences, "browser-entry-users/me/preferences");
  }
  if (
    path === `users/me/teams/${team}/threads` &&
    url.searchParams.get("totalsOnly") === "true"
  ) {
    assert.equal(req.method, "GET");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      totalsOnly: "true",
    });
    assert.ok(req.headers.authorization?.startsWith("Bearer "));
    return json(
      {
        total: 0,
        total_unread_threads: 0,
        total_unread_mentions: 0,
        total_unread_urgent_mentions: 0,
        threads: null,
      },
      "background-thread-totals",
    );
  }
  const additionalRooms = [
    ...(exerciseQuickSwitch ? quickSwitchRooms : []),
    ...(joinedPublicRoom ? [publicRoom] : []),
    ...(creation?.channel ? [creation.channel] : []),
  ];
  const joinedIds = [town, design, ...additionalRooms.map((room) => room.id)];
  const directIds = [...(visible ? [self] : []), ...groups.map(({ id }) => id)];
  const rooms = [
    townRoom,
    {
      id: design,
      team_id: team,
      type: "P",
      name: "design",
      display_name: "Design",
      delete_at: 0,
    },
    ...additionalRooms,
    ...groups.map(({ id, name, display_name }) => ({
      id,
      name,
      display_name,
      team_id: "",
      type: "G",
      delete_at: 0,
    })),
    ...(visible
      ? [
          {
            id: self,
            team_id: "",
            type: "D",
            name: `${member}__${member}`,
            display_name: "",
            delete_at: 0,
          },
        ]
      : []),
  ];
  const routes = new Map<string, unknown>([
    [`users/me/teams/${team}/channels`, rooms],
    [
      `users/me/teams/${team}/channels/members`,
      [...joinedIds, ...directIds].map((channel_id) => ({
        channel_id,
        user_id: member,
        roles: channel_id === design ? "fixture_reader" : "channel_user",
      })),
    ],
    [
      categoryPath,
      {
        order: [
          favoritesCategory,
          ...(showCustom ? [customCategory.id] : []),
          category,
          directCategory,
        ],
        categories: [
          {
            id: favoritesCategory,
            user_id: member,
            team_id: team,
            type: "favorites",
            display_name: "Favorites",
            sorting: "manual",
            sort_order: 0,
            muted: false,
            collapsed: false,
            channel_ids: visible?.townFavorite ? [town] : [],
          },
          ...(showCustom
            ? [
                {
                  ...customCategory,
                  channel_ids: visible?.customCategoryMove ? [town] : [],
                },
              ]
            : []),
          {
            id: category,
            user_id: member,
            team_id: team,
            type: "channels",
            display_name: "Channels",
            sorting: "manual",
            sort_order: 1,
            muted: false,
            collapsed: false,
            channel_ids: visible?.customCategoryDrag
              ? [design, town, ...joinedIds.slice(2)]
              : joinedIds.filter(
                  (id) =>
                    id !== town ||
                    (!visible?.townFavorite && !visible?.customCategoryMove),
                ),
          },
          {
            id: directCategory,
            user_id: member,
            team_id: team,
            type: "direct_messages",
            display_name: "Direct Messages",
            sorting: "recent",
            sort_order: 2,
            muted: false,
            collapsed: false,
            channel_ids: directIds,
          },
        ],
      },
    ],
  ]);
  const townText = systemLinks
    ? `[Open published reply](/system-post-check/browser/pl/${townReply})`
    : townMessage;
  const townPage = postList(town, member, townText);
  const message = townPage.posts[townRoot];
  const fileInfo = {
    id: townFile,
    channel_id: town,
    post_id: townRoot,
    user_id: member,
    name: "window-fixture.pdf",
  };
  const reply = {
    ...message,
    id: townReply,
    root_id: townRoot,
    create_at: 561,
    update_at: 561,
    message: systemLinks
      ? [
          "Discuss this in ~design. [Unsupported inline link](/system-post-check/browser/messages/@alice)",
          "",
          "| Destination |",
          "| :- |",
          `| [Open published root](/system-post-check/browser/pl/${townRoot}) |`,
          ...Array.from({ length: 42 }, (_, index) => `| Example ${index} |`),
          "| [Unsupported conversation](/system-post-check/browser/messages/@alice) |",
          `| [Denied published message](/system-post-check/browser/pl/${deniedPost}) |`,
        ].join("\n")
      : "Reply visible only inside Town’s thread\n\n| Reply col |\n| :- |\n| First | **Exact overflow cell** |",
    file_ids: systemLinks ? [replyFile] : [replyFile, replyVideo],
    ...(systemLinks
      ? {
          props: {
            channel_mentions: {
              design: { display_name: "Design", team_name: "browser" },
            },
          },
        }
      : {
          props: {
            attachments: [
              {
                title: "Thread release status",
                text: "**Reply build passed**",
              },
            ],
          },
        }),
    metadata: {
      ...(systemLinks ? {} : cardEmbed),
      files: [
        {
          id: replyFile,
          name: "reply-photo.png",
          size: Buffer.from(emojiCatalogPng.prefix, "base64").length,
          mime_type: "image/png",
        },
        ...(systemLinks
          ? []
          : [{ id: replyVideo, name: "clip.mp4", mime_type: "video/mp4" }]),
      ],
    },
  };
  if (path === `users/me/teams/${team}/threads/${townRoot}`) {
    assert.equal(req.method, "GET");
    assert.equal(url.search, "");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    if (!acceptedThreadReply)
      return json(
        { message: "Thread membership not found" },
        "unfollowed-town-thread",
        404,
      );
    return json(
      {
        id: townRoot,
        delete_at: 0,
        last_viewed_at: reply.create_at,
        unread_replies: 0,
        unread_mentions: 0,
        post: message,
      },
      "followed-town-thread",
    );
  }
  const earlierReply = {
    ...reply,
    id: earlierReplyId,
    create_at: 560,
    update_at: 560,
    message: "Earlier reply by the same author.",
    props: undefined,
    file_ids: [],
    metadata: undefined,
  };
  const lostRevision = {
    ...earlierReply,
    message: "Reply revised after a lost response",
    update_at: 1560,
    edit_at: 1560,
  };
  const confirmedRevision = {
    ...lostRevision,
    message: "Reply revised by its author",
    update_at: 2560,
    edit_at: 2560,
  };
  const replyRevision =
    visible?.ownEarlierReply === "confirmed"
      ? confirmedRevision
      : visible?.ownEarlierReply === "lost"
        ? lostRevision
        : earlierReply;
  if (visible && path.startsWith(`posts/${earlierReplyId}`)) {
    const ownReply = `posts/${earlierReplyId}`;
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    const { ownEarlierReply } = visible;
    if (path === `${ownReply}/patch`) {
      assert.equal(req.method, "PUT");
      assert.ok(ownEarlierReply === undefined || ownEarlierReply === "lost");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), {
        message: ownEarlierReply
          ? confirmedRevision.message
          : lostRevision.message,
      });
      visible.ownEarlierReply = ownEarlierReply ? "confirmed" : "lost";
      return ownEarlierReply
        ? json(confirmedRevision, "own-reply-patch-confirmed")
        : json(
            { id: "fixture.response_lost", status_code: 503 },
            "own-reply-patch-lost",
            503,
          );
    }
    if (path === `${ownReply}/edit_history`) {
      assert.equal(req.method, "GET");
      assert.equal(ownEarlierReply, "confirmed");
      return json(
        [
          {
            ...lostRevision,
            id: "h".repeat(26),
            original_id: earlierReplyId,
            delete_at: 2560,
          },
        ],
        "own-reply-edits",
      );
    }
    assert.equal(path, ownReply);
    if (req.method === "DELETE") {
      assert.equal(ownEarlierReply, "confirmed");
      visible.ownEarlierReply = "deleted";
      return json({ status: "OK" }, "own-reply-delete");
    }
    assert.equal(req.method, "GET");
    assert.equal(ownEarlierReply, "lost");
    return json(lostRevision, "own-reply-verify");
  }
  const destination = {
    channel_id: town,
    channel_type: "O",
    channel_display_name: "Town Square",
    has_joined_channel: true,
    team_id: team,
    team_type: "O",
    team_display_name: "Fixture team",
    has_joined_team: true,
  };
  const anchors = new Map<string, [unknown, string]>([
    [`files/${townFile}/info`, [fileInfo, "live-search-file-anchor"]],
    [`posts/${townRoot}/info`, [destination, "live-search-destination"]],
    [`posts/${townRoot}`, [message, "live-search-post-anchor"]],
    [
      `posts/${townReply}/info`,
      [
        destination,
        systemLinks
          ? "system-reply-destination"
          : "live-search-reply-destination",
      ],
    ],
    [
      `posts/${townReply}`,
      [reply, systemLinks ? "system-reply-anchor" : "live-search-reply-anchor"],
    ],
  ]);
  if (
    systemLinks &&
    [
      `teams/name/browser/channels/name/${systemGroup.name}`,
      `channels/${systemGroup.id}`,
      `channels/${systemGroup.id}/members/${member}`,
    ].includes(path)
  ) {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, "Bearer fixture-system-post");
    assert.equal(req.headers.cookie, undefined);
    if (path.endsWith(`/members/${member}`)) {
      assert.equal(url.search, "");
      return json(
        { channel_id: systemGroup.id, user_id: member },
        "system-group-membership",
      );
    }
    assert.equal(
      url.search,
      path.startsWith("teams/") ? "?include_deleted=true" : "",
    );
    return json(
      {
        id: systemGroup.id,
        name: systemGroup.name,
        display_name: systemGroup.display_name,
        type: "G",
        team_id: "",
        delete_at: 0,
      },
      "system-group-identity",
    );
  }
  if (systemLinks && path === "users/usernames") {
    assert.equal(req.method, "POST");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    const usernames = await readJson(req);
    assert(Array.isArray(usernames) && usernames.length > 0);
    assert.equal(new Set(usernames).size, usernames.length);
    return json(
      usernames.map((username) => {
        assert(username === "fixture-author" || username === "guest");
        return {
          id: username === "guest" ? "u".repeat(26) : member,
          username,
          update_at: 100,
        };
      }),
      "system-group-profiles",
    );
  }
  if (systemLinks && path === `users/${systemDirect.recipient}`) {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, "Bearer fixture-system-post");
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    return json(
      { id: member, username: "fixture-author", update_at: 100 },
      "system-direct-profile",
    );
  }
  const channelId =
    path === `channels/${town}/posts`
      ? town
      : path === `channels/${design}/posts`
        ? design
        : path === `channels/${self}/posts`
          ? self
          : null;
  const systemGroupCount =
    systemLinks && path === `channels/${systemGroup.id}/stats`;
  const countRoom = systemGroupCount
    ? systemGroup.id
    : joinedIds.find((id) => path === `channels/${id}/stats`);
  const emptyRoomPosts = additionalRooms.some(
    (room) => room.id !== publicRoom.id && path === `channels/${room.id}/posts`,
  );
  const groupPosts = groups.find(({ id }) => path === `channels/${id}/posts`);
  const listRooms = path === `teams/${team}/channels`;
  const queryRooms = path === `teams/${team}/channels/autocomplete`;
  const joinRoom = path === `channels/${publicRoom.id}/members`;
  const joinedPosts = path === `channels/${publicRoom.id}/posts`;
  const thread = path === `posts/${townRoot}/thread`;
  const policy =
    (path === "config/client" || path === "license/client") &&
    req.headers.authorization !== undefined;
  const searchPosts = path === `teams/${team}/posts/search`;
  const searchFiles = path === `teams/${team}/files/search`;
  const namedTeam = systemLinks && path === "teams/name/browser";
  const namedChannel =
    systemLinks &&
    (path === `teams/name/browser/channels/name/${townRoom.name}` ||
      path === "teams/name/browser/channels/name/design" ||
      path === "teams/name/browser/channels/name/by-request" ||
      path === "teams/name/browser/channels/name/by-invitation");
  if (visible && path === `users/${member}/status`) {
    assert.equal(req.method, "PUT");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers["content-type"], "application/json");
    assert.equal(url.search, "");
    const body = await readJson(req);
    if (visible.ownPresence === undefined) {
      assert.deepEqual(body, { user_id: member, status: "away" });
      visible.ownPresence = "away";
      truncateStatusAcknowledgement(res);
      return "live-own-presence-write";
    }
    assert.equal(visible.ownPresence, "away");
    assert.equal(visible.checkedOwnPresence, true);
    assert.deepEqual(body, { user_id: member, status: "dnd", dnd_end_time: 0 });
    visible.ownPresence = "dnd";
    return json(
      { ...body, manual: true, last_activity_at: 0 },
      "live-own-presence-dnd",
    );
  }
  if (
    visible &&
    path === `users/me/teams/${team}/channels/categories` &&
    req.method === "PUT"
  ) {
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    const rows = (await readJson(req)) as Array<{
      id: string;
      user_id: string;
      team_id: string;
      channel_ids: string[];
      sorting: string;
    }>;
    assert.equal(rows.length, 2);
    const custom = rows.find((row) => row.id === customCategory.id);
    if (custom) {
      assert.equal(visible.customCategoryPresent, true);
      const ordinary = rows.find((row) => row.id === category);
      assert(ordinary);
      assert.equal(ordinary.user_id, member);
      assert.equal(ordinary.team_id, team);
      assert.equal(ordinary.sorting, "manual");
      if (visible.customCategoryMove) {
        assert.equal(visible.customCategoryDrag, undefined);
        assert.deepEqual(custom, customCategory);
        assert.deepEqual(ordinary.channel_ids, [
          design,
          town,
          ...joinedIds.slice(2),
        ]);
        visible.customCategoryMove = false;
        visible.customCategoryDrag = true;
        return json(rows, "live-category-drag");
      }
      assert.equal(visible.customCategoryMove, undefined);
      assert.deepEqual(custom, { ...customCategory, channel_ids: [town] });
      assert.deepEqual(
        ordinary.channel_ids,
        joinedIds.filter((id) => id !== town),
      );
      visible.customCategoryMove = true;
      return json(rows, "live-category-move");
    }
    const favorites = rows.find((row) => row.id === favoritesCategory);
    const others = rows.find((row) => row.id === category);
    assert(favorites && others);
    const next = !visible.townFavorite;
    assert.deepEqual(favorites.channel_ids, next ? [town] : []);
    assert.deepEqual(
      others.channel_ids,
      next
        ? joinedIds.filter((id) => id !== town)
        : [town, ...joinedIds.filter((id) => id !== town)],
    );
    for (const row of rows) {
      assert.equal(row.user_id, member);
      assert.equal(row.team_id, team);
      assert.equal(row.sorting, "manual");
    }
    visible.townFavorite = next;
    visible.favoriteWrites = (visible.favoriteWrites ?? 0) + 1;
    return json(rows, "live-favorite-write");
  }
  const exactRoom = rooms.find(({ id }) => path === `channels/${id}`);
  if (exactRoom && req.method === "GET") {
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    return json(
      exactRoom,
      exactRoom.id === town ? "dock-town-channel" : "dock-other-channel",
    );
  }
  const visited = [...joinedIds, ...directIds].find(
    (id) =>
      path === `channels/${id}/members/${member}` ||
      path === `channels/${id}/members/me`,
  );
  if (visited) {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(req.headers.cookie, undefined);
    return json(
      {
        channel_id: visited,
        user_id: member,
        last_viewed_at: 100,
        msg_count: 0,
        msg_count_root: 0,
        mention_count: 0,
        mention_count_root: 0,
        urgent_mention_count: 0,
      },
      path.endsWith("/me") ? "dock-other-member" : "channel-visit-member",
    );
  }
  const presence = path === "users/status/ids";
  const post =
    presence ||
    joinRoom ||
    searchPosts ||
    searchFiles ||
    path === "users/ids" ||
    path === "roles/names" ||
    path === "posts" ||
    path === "commands/execute";
  if (
    !routes.has(path) &&
    !anchors.has(path) &&
    !channelId &&
    !groupPosts &&
    !emptyRoomPosts &&
    !countRoom &&
    !listRooms &&
    !queryRooms &&
    !joinedPosts &&
    !thread &&
    !policy &&
    !namedTeam &&
    !namedChannel &&
    !post
  )
    return;
  assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
  assert.equal(req.headers.cookie, undefined);
  assert.equal(req.method, post ? "POST" : "GET");
  function channelPage(page: FixtureChannelPage, label: string) {
    return json(
      fixtureChannelPosts(url, page),
      url.searchParams.has("since") ? "account-channel-delta" : label,
    );
  }
  if (emptyRoomPosts || (groupPosts && systemLinks))
    return channelPage(
      {
        order: [],
        posts: {},
        next_post_id: "",
        prev_post_id: "",
        first_inaccessible_post_time: 0,
      },
      emptyRoomPosts ? "empty-room-posts" : "system-empty-group",
    );
  if (groupPosts) {
    const { id, postId, message, reactor } = groupPosts;
    const page = postList(id, member, message, postId);
    const post = page.posts[postId];
    return channelPage(
      reactor
        ? {
            ...page,
            posts: {
              ...page.posts,
              [postId]: {
                ...post,
                metadata: {
                  ...post.metadata,
                  reactions: [
                    {
                      post_id: postId,
                      channel_id: id,
                      user_id: reactor,
                      emoji_name: "heart",
                      create_at: 560,
                      update_at: 560,
                      delete_at: 0,
                      remote_id: "",
                    },
                  ],
                },
              },
            },
          }
        : page,
      `live-posts-${id}`,
    );
  }
  if (countRoom) {
    assert.equal(url.search, "?exclude_files_count=true");
    return json(
      {
        channel_id: countRoom,
        member_count: systemGroupCount ? 3 : countRoom === town ? 30 : 7,
      },
      "info-channel-members",
    );
  }
  if (namedTeam) {
    assert.equal(url.search, "");
    return json(
      {
        id: team,
        name: "browser",
        display_name: "Browser team",
        type: "O",
        delete_at: 0,
      },
      "system-named-team",
    );
  }
  if (namedChannel) {
    assert.equal(url.search, "?include_deleted=true");
    if (path.endsWith("/by-invitation"))
      return json(
        {
          id: systemClassicChannel,
          team_id: team,
          type: "P",
          name: "by-invitation",
          display_name: "By invitation",
          delete_at: 0,
        },
        "system-classic-channel",
      );
    if (path.endsWith("/by-request"))
      return json(
        {
          id: systemRequestChannel,
          team_id: team,
          type: "P",
          name: "by-request",
          display_name: "By request",
          delete_at: 0,
          discoverable: true,
        },
        "system-requestable-channel",
      );
    return path.endsWith("/design")
      ? json(
          {
            id: design,
            team_id: team,
            type: "P",
            name: "design",
            display_name: "Design",
            delete_at: 0,
          },
          "system-design-channel",
        )
      : json(townRoom, "system-named-channel");
  }
  if (queryRooms && url.searchParams.get("name") === "fixture-room") {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, `Bearer ${browserToken}`);
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      name: "fixture-room",
    });
    return json(
      [
        {
          ...publicRoom,
          id: "y".repeat(26),
          name: "fixture-room",
          display_name: "Fixture Room",
        },
      ],
      "live-composer-channel-search",
    );
  }
  if (listRooms || queryRooms) {
    assert.deepEqual(
      Object.fromEntries(url.searchParams),
      listRooms ? { page: "0", per_page: "50" } : { name: "release" },
    );
    const room =
      queryRooms && directoryQueryPurpose
        ? { ...publicRoom, purpose: directoryQueryPurpose }
        : publicRoom;
    return json([room], listRooms ? "directory-page" : "directory-query");
  }
  if (joinedPosts) {
    assert.ok(
      joinedPublicRoom,
      "Directory details requested posts before joining",
    );
    return channelPage(
      postList(
        publicRoom.id,
        member,
        "Welcome to Release Notes",
        "j".repeat(26),
      ),
      "directory-posts",
    );
  }
  const anchor = anchors.get(path);
  if (anchor) {
    assert.equal(url.search, "");
    return json(...anchor);
  }
  if (policy) {
    assert.equal(url.search, "?format=old");
    return json(
      path === "config/client"
        ? {
            CollapsedThreads: "always_on",
            DelayChannelAutocomplete: "true",
            TeammateNameDisplay: "username",
            LockProfileFieldsForEmailUsers: "none",
            EnableCustomUserStatuses: "true",
            EnableFileAttachments: "true",
            EnableMobileFileUpload: "true",
            EnableMobileFileDownload: "true",
            MaxFileSize: maxFileSize,
            EnableFileSearch: "true",
            ...(signedEvents && {
              WebsocketURL: "",
              WebsocketSecurePort: "443",
            }),
            ...(systemLinks && { FeatureFlagDiscoverableChannels: "true" }),
          }
        : { IsLicensed: "false" },
      "live-" + path,
    );
  }
  if (thread) {
    const page = {
      ...townPage,
      posts: { [townRoot]: { ...message, is_following: acceptedThreadReply } },
    };
    const query = Object.fromEntries(url.searchParams);
    assert.equal(url.searchParams.size, Object.keys(query).length);
    if (query.perPage === "1") {
      assert(
        acceptedThreadReply && !systemLinks,
        "Subscription read before the accepted thread reply",
      );
      assert.deepEqual(query, {
        direction: "down",
        perPage: "1",
        collapsedThreads: "true",
      });
      return json(
        {
          ...page,
          order: [townRoot, earlierReplyId],
          posts: { ...page.posts, [earlierReplyId]: replyRevision },
          has_next: true,
        },
        "live-window-follow-source",
      );
    }
    if (query.fromPost !== undefined) {
      assert.ok(query.direction === "up" || query.direction === "down");
      const overlapsTail =
        !systemLinks &&
        query.direction === "down" &&
        query.fromPost === earlierReplyId;
      const cursor = overlapsTail ? earlierReply : reply;
      assert.deepEqual(query, {
        direction: query.direction,
        fromPost: cursor.id,
        fromCreateAt: String(cursor.create_at),
        perPage: "60",
        collapsedThreads: "true",
      });
      return json(
        {
          ...page,
          ...(overlapsTail && {
            order: [townRoot, townReply],
            posts: { ...page.posts, [townReply]: reply },
          }),
          has_next: false,
        },
        systemLinks
          ? "live-window-thread"
          : "live-thread-from-reply-" + query.direction,
      );
    }
    // A permalink lookup and the account's history fill can read the same
    // thread concurrently. Each uses its own signed request shape.
    const singleReply = systemLinks || visible?.ownEarlierReply === "deleted";
    const focusedHistory =
      systemLinks &&
      !ordinaryReadingThread &&
      query.direction === "down" &&
      query.skipFetchThreads !== undefined;
    const singleReplyRefresh =
      singleReply && query.direction === "down" && !focusedHistory;
    assert.deepEqual(query, {
      direction: focusedHistory || singleReplyRefresh ? "down" : "up",
      perPage: "60",
      collapsedThreads: "true",
      ...(focusedHistory && {
        skipFetchThreads: "false",
        collapsedThreadsExtended: "false",
      }),
    });
    return json(
      {
        ...page,
        order: singleReply
          ? [townRoot, townReply]
          : [townRoot, townReply, earlierReplyId],
        posts: {
          ...page.posts,
          ...(singleReply ? {} : { [earlierReplyId]: replyRevision }),
          [townReply]: reply,
        },
        has_next: false,
      },
      singleReplyRefresh && !systemLinks
        ? "live-thread-from-reply-down"
        : "live-window-thread",
    );
  }
  if (channelId) {
    if (systemLinks) {
      if (channelId === self) {
        return channelPage(
          postList(self, member, "Personal fixture message"),
          "system-personal-history",
        );
      }
      if (channelId === design) {
        return channelPage(
          {
            order: [],
            posts: {},
            next_post_id: "",
            prev_post_id: "",
            first_inaccessible_post_time: 0,
          },
          "system-empty-history",
        );
      }
      if (
        url.searchParams.has("since") ||
        (!url.searchParams.has("before") && !url.searchParams.has("after"))
      )
        return channelPage(townPage, "system-channel-head");
      const side = url.searchParams.has("before") ? "before" : "after";
      assert.equal(channelId, town);
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        [side]: townRoot,
        page: "0",
        per_page: "30",
        skipFetchThreads: "false",
        collapsedThreads: "true",
        collapsedThreadsExtended: "false",
      });
      return json(
        {
          order: [],
          posts: {},
          next_post_id: "",
          prev_post_id: "",
          first_inaccessible_post_time: 0,
        },
        "system-neighbors-" + side,
      );
    }
    return channelPage(
      postList(
        channelId,
        member,
        channelId === town
          ? townMessage
          : channelId === self
            ? "Personal fixture message"
            : "Design fixture message",
      ),
      "live-posts-" + channelId,
    );
  }
  if (post) {
    assert.equal(url.search, "");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (joinRoom) {
      assert.equal(
        joinedPublicRoom,
        false,
        "Directory sent the membership request twice",
      );
      assert.deepEqual(body, { user_id: member });
      return json(
        { channel_id: publicRoom.id, user_id: member },
        "directory-join",
        201,
      );
    }
    if (presence) {
      assert(Array.isArray(body) && body.length > 0);
      assert.equal(new Set(body).size, body.length);
      const peerRead = canCheckPostPresence && body.includes(postPresencePeer);
      assert(
        body.every(
          (id) =>
            id === member ||
            presencePeers.includes(id) ||
            (peerRead && id === postPresencePeer),
        ),
      );
      if (peerRead)
        assert.notEqual(visible.display?.availability_status_on_posts, "false");
      const checking =
        body.includes(member) &&
        visible?.ownPresence === "away" &&
        !visible.checkedOwnPresence;
      if (checking) visible.checkedOwnPresence = true;
      const ownStatus = visible ? (visible.ownPresence ?? "ooo") : "dnd";
      return json(
        body.map((id) => ({
          user_id: id,
          status: id === member ? ownStatus : "online",
          manual: id === member,
          last_activity_at: 0,
          dnd_end_time: 0,
        })),
        peerRead
          ? "post-presence-peer-read"
          : checking
            ? "live-own-presence-readback"
            : "live-own-presence",
      );
    }
    if (searchPosts || searchFiles) {
      const presenceSearch =
        canCheckPostPresence &&
        searchPosts &&
        body.terms === "author availability fixture";
      assert.deepEqual(body, {
        terms: presenceSearch
          ? "author availability fixture"
          : "window fixture",
        page: 0,
        per_page: 20,
        time_zone_offset: 20700,
        include_deleted_channels: true,
        is_or_search: false,
      });
      if (presenceSearch) {
        return json(
          {
            ...postList(
              town,
              postPresencePeer,
              "Presence fixture peer message",
              "presencefixturepost".padEnd(26, "0"),
            ),
            matches: {},
          },
          "post-presence-search",
        );
      }
      if (searchPosts) {
        const page = postList(town, member, "Search found this fixture post");
        return json(
          {
            ...page,
            order: [townReply, townRoot],
            posts: {
              ...page.posts,
              [townReply]: { ...reply, message: "Search found this reply" },
            },
            matches: {},
          },
          "live-search-posts",
        );
      }
      return json(
        {
          order: [townFile],
          file_infos: { [townFile]: fileInfo },
          first_inaccessible_file_time: 0,
          prev_file_info_id: "",
          next_file_info_id: "",
        },
        "live-search-files",
      );
    }
    if (path === "commands/execute") {
      assert.deepEqual(body, {
        channel_id: town,
        team_id: team,
        command: "/me repeat from the window",
      });
      return json(
        {
          response_type: "ephemeral",
          text: "The fixture received the confirmed repeat.",
          username: "",
          channel_id: town,
          icon_url: "",
          type: "",
          props: null,
          goto_location: "",
          trigger_id: "",
          skip_slack_parsing: false,
          attachments: null,
          extra_responses: null,
        },
        "live-window-command-repeat",
      );
    }
    if (path === "posts") {
      const pending = body.pending_post_id;
      assert.equal(typeof pending, "string");
      assert.ok(pending.startsWith(member + ":"));
      if (body.file_ids) {
        const reply = body.root_id === townRoot;
        const file = reply ? "composer-reply" : "composer-ready";
        const id = composerFileIds[file];
        assert.deepEqual(body, {
          channel_id: town,
          message: reply ? "" : "Sent with a file from the editor",
          ...(reply && { root_id: townRoot }),
          pending_post_id: pending,
          file_ids: [id],
        });
        return json(
          {
            id: (reply ? "composerwindowreply" : "composerwindowpost").padEnd(
              26,
              "0",
            ),
            user_id: member,
            ...body,
            root_id: reply ? townRoot : "",
            delete_at: 0,
            metadata: {
              files: [{ id, name: `${file}.txt`, size: file.length }],
            },
          },
          reply ? "composer-send-reply" : "composer-send-post",
          201,
        );
      }
      const reply = body.message === "Posted from the thread window";
      assert.deepEqual(body, {
        channel_id: town,
        message: reply
          ? "Posted from the thread window"
          : "Posted from the channel window",
        ...(reply && { root_id: townRoot }),
        pending_post_id: pending,
      });
      return json(
        {
          id: (reply ? "windowreply" : "windowpost").padEnd(26, "0"),
          user_id: member,
          ...body,
          root_id: reply ? townRoot : "",
          delete_at: 0,
        },
        reply ? "live-window-send-reply" : "live-window-send",
        201,
      );
    }
    if (path === "roles/names") {
      const names = [
        "channel_user",
        "fixture_reader",
        "system_user",
        "team_user",
      ];
      assert.deepEqual(body.sort(), names);
      return json(
        names.map((name) => ({
          name,
          permissions:
            name === "team_user"
              ? [
                  "list_team_channels",
                  "join_public_channels",
                  ...(creation
                    ? [
                        "create_public_channel",
                        "create_private_channel",
                        "manage_private_channel_properties",
                        "delete_private_channel",
                        "manage_team",
                      ]
                    : []),
                ]
              : name === "channel_user" ||
                  (name === "fixture_reader" && restoredPosting)
                ? [
                    "create_post",
                    "upload_file",
                    "edit_post",
                    "delete_post",
                    ...(allowReactions
                      ? ["add_reaction", "remove_reaction"]
                      : []),
                  ]
                : [],
        })),
        "live-roles",
      );
    }
    if (
      canCheckPostPresence &&
      Array.isArray(body) &&
      body.includes(postPresencePeer)
    ) {
      assert(body.every((id) => id === member || id === postPresencePeer));
      return json(
        body.map((id) => ({
          id,
          username: id === member ? "fixture-author" : "fixture-presence-peer",
          update_at: 100,
        })),
        "post-presence-peer-profile",
      );
    }
    assert.deepEqual(body, [member]);
    return json(
      [{ id: member, username: "fixture-author", update_at: 100 }],
      "live-authors",
    );
  }
  assert.equal(
    url.search,
    path.endsWith("/channels") ? "?include_deleted=true" : "",
  );
  return json(routes.get(path), "live-" + path.split("/").at(-1));
}
