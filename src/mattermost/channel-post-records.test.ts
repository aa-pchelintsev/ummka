import { describe, expect, it } from "vitest";
import expected from "../../contracts/mattermost/fixtures/channel-post-changes.json";
import windowPage from "../../contracts/mattermost/fixtures/channel-window-page.json";
import teamSlugs from "../../contracts/mattermost/fixtures/team-link-slugs.json";
import { PostListFromJSON } from "../../vendor/mattermost/index.js";
import { eventProfileIds } from "./channel-event-details.ts";
import { channelHistoryPage } from "./channel-history-page.ts";
import {
  channelPostChange,
  channelPostChanges,
  mergePostObservation,
} from "./channel-post-records.ts";
import { parseChannelsLink } from "./channels-link.ts";
import { assembleFocusedHistory } from "./focused-history.ts";
import type { LocalPost } from "./local-history.ts";

it.each(["keep", "refresh"] as const)(
  "keeps the body and committed root summary independently ordered (%s)",
  (equal) => {
    const prior = {
      message: "earlier body",
      updateAt: 10,
      threadSummaryObservation: "8",
      threadSummary: { replyCount: 3, lastReplyAt: 500, participantIds: null },
    };
    const edited = {
      ...prior,
      message: "edited",
      updateAt: 20,
      threadSummaryObservation: "7",
      threadSummary: { ...prior.threadSummary, replyCount: 1 },
    };
    for (const [first, second] of [
      [prior, edited],
      [edited, prior],
    ]) {
      expect(mergePostObservation(first, second, equal)).toMatchObject({
        message: "edited",
        updateAt: 20,
        threadSummaryObservation: "8",
        threadSummary: prior.threadSummary,
      });
    }
  },
);

const channel = "c".repeat(26);
const root = "r".repeat(26);
const reply = "p".repeat(26);
const removed = "d".repeat(26);
const post = {
  id: root,
  channel_id: channel,
  user_id: "a".repeat(26),
  root_id: "",
  type: "",
  create_at: 100,
  update_at: 110,
  edit_at: 108,
  delete_at: 0,
  is_pinned: true,
  message: "![sky](https://chat.example.test/api/v4/image?url=sky)",
  message_source: "![sky](https://images.example.test/sky.png)",
  hashtags: "",
  props: {
    from_webhook: "true",
    ai_generated_by: "b".repeat(26),
    ai_generated_by_username: "fixture-ai",
    override_username: "fixture",
    data: {},
  },
  metadata: { priority: { priority: "important" } },
};
function changes(posts: object) {
  return channelPostChanges(
    channel,
    PostListFromJSON({ order: [root], posts }),
  );
}

const reaction = {
  post_id: root,
  channel_id: channel,
  user_id: "a".repeat(26),
  emoji_name: "+1",
  create_at: 110,
  update_at: 110,
  delete_at: 0,
  remote_id: "",
};

function decode(postRecord: object) {
  const row = PostListFromJSON({ order: [root], posts: { [root]: postRecord } })
    .posts?.[root];
  if (!row) throw Error("Missing decoded fixture post.");
  return row;
}

it("keeps valid channel mentions from a signed post and distinguishes partial and empty maps", () => {
  const source = { ...post, message: "Ask in ~ummka or ~retired" };
  const props = {
    channel_mentions: {
      ummka: { display_name: "Ummka", team_name: "workspace", id: channel },
      retired: { display_name: "Retired", team_name: "../other" },
      "../other": { display_name: "Other", team_name: "workspace" },
    },
  };
  const withMentions = channelPostChange(
    channel,
    root,
    decode({ ...source, props }),
  );
  expect(withMentions).toHaveProperty("channelMentions", {
    ummka: { displayName: "Ummka", teamName: "workspace" },
  });
  const partial = channelPostChange(channel, root, decode(source), {
    priority: "partial",
  });
  expect(partial).not.toHaveProperty("channelMentions");
  const empty = channelPostChange(channel, root, decode(source));
  expect(empty).toHaveProperty("channelMentions", {});
  if (
    withMentions.kind !== "save" ||
    partial.kind !== "save" ||
    empty.kind !== "save"
  )
    throw Error("Missing projected posts");
  expect(
    mergePostObservation(withMentions, partial, "refresh").channelMentions,
  ).toBe(withMentions.channelMentions);
  expect(
    mergePostObservation(withMentions, empty, "refresh").channelMentions,
  ).toEqual({});
});

it("reads the subject of channel events separately from their author", () => {
  const memberId = "b".repeat(26);
  const source = {
    ...post,
    type: "system_add_to_channel",
    message: "opaque server text",
    props: { username: "vera", addedUsername: "egor", addedUserId: memberId },
  };
  expect(changes({ [root]: source })[0]).toMatchObject({
    userId: post.user_id,
    message: source.message,
    channelEvent: {
      kind: "member",
      memberId,
      memberName: "egor",
      actorName: "vera",
    },
  });
  expect(
    changes({ [root]: { ...source, props: { addedUsername: "egor" } } })[0],
  ).not.toHaveProperty("channelEvent");
  expect(
    changes({ [root]: { ...source, type: "system_join_channel" } })[0],
  ).toMatchObject({ channelEvent: { memberId: post.user_id } });
  expect(
    changes({
      [root]: {
        ...source,
        type: "system_displayname_change",
        props: {
          username: "vera",
          old_displayname: "Design",
          new_displayname: "Studio",
        },
      },
    })[0],
  ).toMatchObject({
    channelEvent: { kind: "change", before: "Design", after: "Studio" },
  });
  expect(changes({ [root]: { ...source, type: "" } })[0]).not.toHaveProperty(
    "channelEvent",
  );
});

it("keeps the correct team member and group profiles from Mattermost props", () => {
  const id = "b".repeat(26);
  const second = "d".repeat(26);
  const capture = (type: string, props: object) => {
    const row = changes({
      [root]: { ...post, type, message: "opaque", props },
    })[0];
    if (row.kind !== "save") throw Error("Missing event");
    return row;
  };
  const names = { username: "vera", addedUsername: "egor", addedUserId: id };
  for (const type of [
    "system_join_team",
    "system_leave_team",
    "system_remove_from_team",
  ]) {
    const row = capture(type, { ...names, removedUserId: id });
    expect(row.channelEvent).toEqual({
      kind: "member",
      memberId: post.user_id,
      memberName: "vera",
      actorName: "vera",
    });
    expect(eventProfileIds(row)).toEqual([post.user_id]);
  }
  const add = capture("system_add_to_team", names);
  expect(add.channelEvent).toEqual({
    kind: "member",
    memberId: id,
    memberName: "egor",
    actorName: "vera",
  });
  expect(eventProfileIds(add)).toEqual([post.user_id, id]);
  const group = {
    convertedByUserId: post.user_id,
    gmMembersDuringConversionIDs: [id, post.user_id, second, id],
  };
  const conversion = capture("system_gm_to_channel", group);
  expect(conversion.channelEvent).toEqual({
    kind: "conversion",
    memberIds: [id, second],
  });
  expect(eventProfileIds(conversion)).toEqual([post.user_id, id, second]);
  for (const props of [
    { ...group, convertedByUserId: id },
    { ...group, gmMembersDuringConversionIDs: [id, "invalid"] },
    { ...group, gmMembersDuringConversionIDs: [] },
    {},
  ])
    expect(capture("system_gm_to_channel", props).channelEvent).toBeUndefined();
  expect(
    capture("system_add_to_team", { addedUserId: "invalid" }).channelEvent,
  ).toBeUndefined();
  expect(
    capture("system_autotranslation", { enabled: "false" }).channelEvent,
  ).toBeUndefined();
  for (const type of [
    "system_change_chan_privacy",
    "system_move_channel",
    "system_team_abac_removal",
  ])
    expect(capture(type, names).channelEvent).toBeUndefined();
});

it.each(["header", "purpose"])(
  "keeps both %s values independently of the server language",
  (field) => {
    const read = (before: unknown, after: unknown) =>
      changes({
        [root]: {
          ...post,
          type: `system_${field}_change`,
          message: "opaque server text",
          props: {
            username: "vera",
            [`old_${field}`]: before,
            [`new_${field}`]: after,
          },
        },
      })[0];
    const value = "from: 🐻 to: #tag\n- item";
    for (const [before, after] of [
      ["", value],
      [value, ""],
      [value, "New"],
    ])
      expect(read(before, after)).toMatchObject({
        message: "opaque server text",
        channelEvent: { kind: "change", before, after, actorName: "vera" },
      });
    for (const [before, after] of [
      [undefined, value],
      [value, 42],
      ["", ""],
    ])
      expect(read(before, after)).not.toHaveProperty("channelEvent");
  },
);

it("accepts flat event counts only from a request that asked the server to count replies", () => {
  const page = PostListFromJSON({
    order: [root],
    posts: {
      [root]: { ...post, type: "system_add_to_channel", reply_count: 3 },
    },
  });
  expect(channelPostChanges(channel, page, false, true)[0]).toMatchObject({
    threadSummary: { replyCount: 3, lastReplyAt: 0, participantIds: null },
  });
  expect(channelPostChanges(channel, page, false, false)[0]).not.toHaveProperty(
    "threadSummary",
  );
});

describe("delivered reminder targets", () => {
  const target = "x".repeat(26);
  const props = {
    post_id: target,
    team_name: "",
    username: "fixture.author",
    target_time: 1900000000,
    unsafe_url: "https://unrelated.example.test",
  };
  const reminder = { ...post, type: "reminder", props };

  const supplementaryParent = (observation: object) => {
    const page = PostListFromJSON({
      order: [reply],
      posts: {
        [reply]: {
          ...post,
          id: reply,
          root_id: root,
          create_at: 150,
          update_at: 150,
        },
        [root]: observation,
      },
    });
    return channelPostChanges(channel, page).find((row) => row.id === root);
  };

  it("takes the delivered reminder target from a complete parent accompanying a newer reply", () => {
    expect(supplementaryParent(reminder)).toHaveProperty("reminderTarget", {
      kind: "target",
      postId: target,
      teamName: "",
      username: props.username,
    });
  });

  it.each([undefined, {}, { post_id: target }, { team_name: "" }])(
    "keeps a supplemental parent's confirmed target when its props are incomplete (%j)",
    (partial) => {
      const current = supplementaryParent(reminder);
      const incoming = supplementaryParent({
        ...reminder,
        props: partial,
        update_at: 124,
      });
      if (current?.kind !== "save" || incoming?.kind !== "save")
        throw Error("Expected saved supplementary posts.");
      expect(incoming).not.toHaveProperty("reminderTarget");
      expect(
        mergePostObservation(current, incoming, "refresh").reminderTarget,
      ).toEqual(current.reminderTarget);
    },
  );

  it("recognizes explicitly invalid coordinates on a supplemental parent", () => {
    expect(
      supplementaryParent({ ...reminder, props: { ...props, post_id: root } }),
    ).toHaveProperty("reminderTarget", { kind: "unavailable" });
  });
  it("uses the same named team addresses as the link router", () => {
    const base = "https://chat.example.test/mm";
    for (const [names, valid] of [
      [teamSlugs.allowed, true],
      [teamSlugs.rejected, false],
    ] as const) {
      for (const teamName of names) {
        const path = `${base}/${encodeURIComponent(teamName)}/pl/${target}`;
        const route = parseChannelsLink(base, path);
        expect(route?.team === teamName, teamName).toBe(valid);
        const row = changes({
          [root]: { ...reminder, props: { ...props, team_name: teamName } },
        })[0];
        expect(row).toHaveProperty(
          "reminderTarget",
          valid
            ? {
                kind: "target",
                postId: target,
                teamName,
                username: props.username,
              }
            : { kind: "unavailable" },
        );
      }
    }
    expect(
      parseChannelsLink(base, `${base}/_redirect/pl/${target}`),
    ).toMatchObject({
      kind: "permalink",
      team: null,
    });
    expect(parseChannelsLink(base, `${base}//pl/${target}`)).toBeNull();
    expect(changes({ [root]: reminder })[0]).toHaveProperty(
      "reminderTarget.teamName",
      "",
    );
  });

  it.each(["", "winter", "legacy__team"])(
    "keeps only the target from a complete reminder (%j)",
    (teamName) => {
      const wire = { ...reminder, props: { ...props, team_name: teamName } };
      expect(changes({ [root]: wire })[0]).toMatchObject({
        kind: "save",
        message: post.message,
        messageSource: post.message_source,
      });
      expect(changes({ [root]: wire })[0]).toHaveProperty("reminderTarget", {
        kind: "target",
        postId: target,
        teamName,
        username: "fixture.author",
      });
    },
  );

  it.each([
    undefined,
    { ...props, post_id: "missing" },
    { ...props, post_id: root },
    { ...props, team_name: null },
    { ...props, team_name: "winter/../../spring" },
    { ...props, team_name: "c".repeat(65) },
  ])(
    "keeps a valid post visible when its target is invalid (%j)",
    (invalid) => {
      expect(
        changes({ [root]: { ...reminder, props: invalid } })[0],
      ).toMatchObject({
        kind: "save",
        type: "reminder",
        message: post.message,
        reminderTarget: { kind: "unavailable" },
      });
    },
  );

  it.each([
    { targetVersion: 110, partialVersion: 124, completeFirst: true },
    { targetVersion: 110, partialVersion: 124, completeFirst: false },
    { targetVersion: 124, partialVersion: 124, completeFirst: true },
    { targetVersion: 124, partialVersion: 124, completeFirst: false },
  ])(
    "assembles a reminder target only at its source revision ($targetVersion, $partialVersion, first=$completeFirst)",
    ({ targetVersion, partialVersion, completeFirst }) => {
      const neighbor = (id: string, version: number, fields: object) =>
        PostListFromJSON({
          order: [id],
          posts: {
            [id]: { ...post, id, root_id: root },
            [root]: { ...reminder, update_at: version, props: fields },
          },
        });
      const anchor = "k".repeat(26);
      const complete = neighbor("n".repeat(26), targetVersion, props);
      const partial = neighbor("o".repeat(26), partialVersion, {});
      const result = assembleFocusedHistory({
        channelId: channel,
        collapsedThreads: false,
        anchorId: anchor,
        after: completeFirst ? complete : partial,
        before: completeFirst ? partial : complete,
        thread: PostListFromJSON({
          order: [anchor],
          posts: { [anchor]: { ...post, id: anchor } },
        }),
      });
      const saved = result.changes.find((row) => row.id === root);
      expect(saved).toMatchObject({ kind: "save", updateAt: partialVersion });
      if (saved?.kind !== "save") throw Error("Missing supplementary parent");
      expect(saved.reminderTarget).toEqual(
        targetVersion === partialVersion
          ? {
              kind: "target",
              postId: target,
              teamName: "",
              username: "fixture.author",
            }
          : undefined,
      );
    },
  );

  it("omits an invalid optional username and ignores other types and deleted posts", () => {
    const wire = { ...reminder, props: { ...props, username: "invalid name" } };
    expect(changes({ [root]: wire })[0]).toHaveProperty("reminderTarget", {
      kind: "target",
      postId: target,
      teamName: "",
    });
    expect(changes({ [root]: { ...wire, type: "" } })[0]).not.toHaveProperty(
      "reminderTarget",
    );
    expect(changes({ [root]: { ...wire, delete_at: 120 } })[0]).toEqual({
      kind: "remove",
      id: root,
      channelId: channel,
    });
  });

  it("keeps a confirmed target through partial and stale observations for the same type", () => {
    const [confirmed] = changes({ [root]: reminder });
    const partial = channelPostChange(
      channel,
      root,
      decode({ ...reminder, props: {} }),
    );
    const stale = changes({
      [root]: { ...reminder, props: {}, update_at: 109 },
    })[0];
    const ordinary = changes({
      [root]: { ...reminder, type: "", update_at: 111 },
    })[0];
    if (
      confirmed.kind !== "save" ||
      partial.kind !== "save" ||
      stale.kind !== "save" ||
      ordinary.kind !== "save"
    )
      throw Error("Expected saved rows");
    expect(partial).not.toHaveProperty("reminderTarget");
    expect(mergePostObservation(confirmed, partial, "refresh")).toHaveProperty(
      "reminderTarget",
      confirmed.reminderTarget,
    );
    expect(mergePostObservation(confirmed, stale, "refresh")).toBe(confirmed);
    expect(
      mergePostObservation(confirmed, ordinary, "refresh").reminderTarget,
    ).toBeUndefined();
  });
});

describe("reactions from channel history", () => {
  it("keeps separate active rows for two users who chose the same emoji", () => {
    const wire = {
      ...post,
      has_reactions: true,
      metadata: {
        reactions: [reaction, { ...reaction, user_id: "b".repeat(26) }],
      },
    };
    expect(changes({ [root]: wire })[0]).toHaveProperty(
      "reactions",
      decode(wire).metadata?.reactions,
    );
  });

  it.each([
    { post_id: reply },
    { channel_id: "x".repeat(26) },
    { user_id: "missing" },
    { emoji_name: "not an emoji" },
    { delete_at: 111 },
  ])("rejects a reaction outside the active post contract (%j)", (invalid) => {
    expect(() =>
      changes({
        [root]: {
          ...post,
          has_reactions: true,
          metadata: { reactions: [{ ...reaction, ...invalid }] },
        },
      }),
    ).toThrow("Invalid active Mattermost post reaction.");
  });

  it("never counts one user twice for the exact same emoji", () => {
    expect(() =>
      changes({
        [root]: {
          ...post,
          has_reactions: true,
          metadata: { reactions: [reaction, reaction] },
        },
      }),
    ).toThrow("Duplicate active Mattermost post reaction.");
  });

  it("treats a positive flag without rows as unknown even when the list is present but empty", () => {
    expect(
      changes({
        [root]: { ...post, has_reactions: true, metadata: { reactions: [] } },
      })[0],
    ).not.toHaveProperty("reactions");
    expect(
      changes({
        [root]: { ...post, has_reactions: false, metadata: { reactions: [] } },
      })[0],
    ).toHaveProperty("reactions", []);
  });

  it("keeps known reactions across partial sources and clears them on a confirmed empty list", () => {
    const [full] = changes({
      [root]: {
        ...post,
        has_reactions: true,
        metadata: { reactions: [reaction] },
      },
    });
    const [missingRows] = changes({
      [root]: { ...post, has_reactions: true, update_at: 111 },
    });
    const partial = channelPostChange(
      channel,
      root,
      decode({ ...post, update_at: 112 }),
      { priority: "partial", embeds: "partial" },
    );
    const [cleared] = changes({ [root]: { ...post, update_at: 112 } });
    if (
      full.kind !== "save" ||
      missingRows.kind !== "save" ||
      partial.kind !== "save" ||
      cleared.kind !== "save"
    )
      throw Error("Unexpected deleted fixture post.");
    expect(missingRows).not.toHaveProperty("reactions");
    expect(partial).not.toHaveProperty("reactions");
    const preserved = mergePostObservation(
      mergePostObservation(full, missingRows, "refresh"),
      partial,
      "refresh",
    );
    expect(preserved).toHaveProperty(
      "reactions",
      decode({
        ...post,
        metadata: { reactions: [reaction] },
      }).metadata?.reactions,
    );
    expect(mergePostObservation(preserved, cleared, "keep")).toHaveProperty(
      "reactions",
      [],
    );
  });
});

describe("channel post records", () => {
  it("projects thread replies outside the order and strips all content on deletion", () => {
    const dictionary = {
      [root]: post,
      [reply]: {
        ...post,
        id: reply,
        root_id: root,
        create_at: 101,
        update_at: 101,
        edit_at: 0,
        message: "Reply #sky",
        message_source: undefined,
        hashtags: "#sky",
        is_pinned: false,
        props: { attachments: [{ title: "Release reply", text: "**Ready**" }] },
        metadata: { embeds: [{ type: "message_attachment" }] },
      },
      [removed]: { ...post, id: removed, delete_at: 123 },
    };
    const full = expected.map((change) =>
      change.kind === "save"
        ? {
            ...change,
            reactions: [],
            ...(change.id === root && {
              acknowledgements: { kind: "notRequested" },
            }),
          }
        : change,
    );
    expect(changes(dictionary)).toEqual(full);
    const before = "e".repeat(26);
    expect(
      channelHistoryPage(
        { channelId: channel, collapsedThreads: true, before },
        PostListFromJSON({
          order: [root],
          posts: dictionary,
          prev_post_id: "",
          next_post_id: before,
          first_inaccessible_post_time: 0,
        }),
      ),
    ).toEqual({ ...windowPage, changes: full });
    expect(changes({})).toEqual([]);
    expect(() => channelPostChanges(channel, {})).toThrow(TypeError);
  });
  it("distinguishes a full root outside order from a partial read of the same post", () => {
    const wire = {
      ...post,
      message: "",
      props: { attachments: [{ title: "Release candidate" }] },
      metadata: { embeds: [{ type: "message_attachment" }] },
    };
    const page = PostListFromJSON({ order: [reply], posts: { [root]: wire } });
    expect(channelPostChanges(channel, page)[0]).toMatchObject({
      kind: "save",
      cards: [{ title: "Release candidate" }],
    });
    expect(
      channelPostChange(
        channel,
        root,
        { ...page.posts?.[root], metadata: {} },
        { embeds: "partial" },
      ),
    ).not.toHaveProperty("cards");
  });
  it.each([
    [undefined, false],
    [null, false],
    [{}, false],
    [{ other: "value" }, false],
    [{ from_webhook: null }, false],
    [{ from_webhook: "true" }, true],
    [{ from_webhook: "false" }, undefined],
    [{ from_webhook: "True" }, undefined],
    [{ from_webhook: "" }, undefined],
    [{ from_webhook: true }, undefined],
    [{ from_webhook: false }, undefined],
    [{ from_webhook: 0 }, undefined],
    [{ from_webhook: 1 }, undefined],
    [{ from_webhook: {} }, undefined],
    [{ from_webhook: [] }, undefined],
    [[], undefined],
    ["malformed", undefined],
  ])("observes only the canonical webhook marker in %j", (props, observed) => {
    const [change] = changes({ [root]: { ...post, props } });
    expect(change).toMatchObject({ kind: "save", id: root });
    expect(change).not.toHaveProperty("props");
    if (observed === undefined)
      expect(change).not.toHaveProperty("fromWebhook");
    else expect(change).toHaveProperty("fromWebhook", observed);
  });
  it("keeps a webhook label on its own post and only with a canonical marker", () => {
    const read = (props: object) => changes({ [root]: { ...post, props } })[0];
    const fields = {
      override_username: " kustomize-controller ",
      use_user_icon: "true",
      webhook_display_name: "FluxCD",
    };
    expect(read(fields)).not.toHaveProperty("webhookAuthor");
    expect(read({ ...fields, from_webhook: true })).not.toHaveProperty(
      "webhookAuthor",
    );
    expect(read({ ...fields, from_webhook: "true" })).toMatchObject({
      userId: post.user_id,
      webhookAuthor: { username: "kustomize-controller", userIcon: "always" },
    });
    for (const use_user_icon of ["1", "false"]) {
      expect(read({ from_webhook: "true", use_user_icon })).toHaveProperty(
        "webhookAuthor",
        { userIcon: "desktop" },
      );
    }
    for (const use_user_icon of [null, true, ""]) {
      expect(read({ from_webhook: "true", use_user_icon })).toHaveProperty(
        "webhookAuthor",
        {},
      );
    }
    for (const override_username of [null, 12, "  "]) {
      expect(read({ from_webhook: "true", override_username })).toHaveProperty(
        "webhookAuthor",
        {},
      );
    }
  });

  it.each(["keep", "refresh"] as const)(
    "merges webhook details with their origin (%s)",
    (equal) => {
      const prior = { updateAt: 10, fromWebhook: true };
      const named = {
        ...prior,
        webhookAuthor: { username: "build" },
      };
      expect(mergePostObservation(prior, named, equal)).toMatchObject(named);
      expect(mergePostObservation(named, prior, equal)).toMatchObject(named);
      const cleared = {
        ...prior,
        updateAt: 11,
        webhookAuthor: {},
      };
      expect(mergePostObservation(named, cleared, equal)).toEqual(cleared);
      expect(mergePostObservation(cleared, named, equal)).toEqual(cleared);
      const personal = { updateAt: 12, fromWebhook: false };
      expect(mergePostObservation(named, personal, equal)).toEqual(personal);
      expect(
        mergePostObservation(personal, { ...named, updateAt: 12 }, equal),
      ).toEqual(personal);
    },
  );

  it("distinguishes a requested acknowledgement list, a confirmed empty list and a disabled request", () => {
    const userId = "u".repeat(26);
    const participant = {
      user_id: userId,
      post_id: root,
      channel_id: channel,
      acknowledged_at: 120,
    };
    for (const [requested, rows, observed] of [
      [
        true,
        [participant, { ...participant, acknowledged_at: 125 }],
        {
          kind: "requested",
          participants: [{ userId, acknowledgedAt: 125 }],
        },
      ],
      [true, undefined, { kind: "requested", participants: [] }],
      [false, [participant], { kind: "notRequested" }],
    ] as const) {
      const page = PostListFromJSON({
        order: [root],
        posts: {
          [root]: {
            ...post,
            metadata: {
              priority: { priority: "important", requested_ack: requested },
              acknowledgements: rows,
            },
          },
          [reply]: { ...post, id: reply, metadata: undefined },
        },
      });
      const [ordered, extra] = channelPostChanges(channel, page);
      expect(ordered).toMatchObject({
        displayPriority: "important",
        acknowledgements: observed,
      });
      expect(extra).not.toHaveProperty("acknowledgements");
    }
  });

  it.each(["post_id", "channel_id"] as const)(
    "cannot store a participant belonging to another %s",
    (foreign) => {
      const page = PostListFromJSON({
        order: [root],
        posts: {
          [root]: {
            ...post,
            metadata: {
              priority: { requested_ack: true },
              acknowledgements: [
                {
                  user_id: "u".repeat(26),
                  post_id: root,
                  channel_id: channel,
                  acknowledged_at: 120,
                  [foreign]: "x".repeat(26),
                },
              ],
            },
          },
        },
      });
      expect(() => channelPostChanges(channel, page)).toThrow(TypeError);
    },
  );

  it("keeps a complete acknowledgement observation when focused history merges a partial root", () => {
    const [observed] = changes({
      [root]: {
        ...post,
        metadata: { priority: { requested_ack: true } },
      },
    });
    const partial = channelPostChange(channel, root, decode(post), {
      priority: "partial",
      embeds: "partial",
    });
    const [disabled] = changes({ [root]: post });
    if (
      observed.kind !== "save" ||
      partial.kind !== "save" ||
      disabled.kind !== "save"
    )
      throw Error("Unexpected deleted fixture post.");
    const retained = mergePostObservation(observed, partial, "refresh");
    expect(retained.acknowledgements).toEqual({
      kind: "requested",
      participants: [],
    });
    expect(mergePostObservation(retained, disabled, "keep")).toHaveProperty(
      "acknowledgements",
      { kind: "notRequested" },
    );
  });
  it.each([
    [undefined, "standard", undefined],
    [{ priority: { priority: "" } }, "standard", "standard"],
    [{ priority: { priority: "important" } }, "important", "important"],
    [
      { priority: { priority: "urgent", requested_ack: true } },
      "urgent",
      "urgent",
    ],
    [{ priority: { priority: "experimental" } }, "other", "other"],
    [{ priority: { priority: "standard" } }, "other", "other"],
    [{ priority: { requested_ack: true } }, "standard", undefined],
    [{ priority: { priority: true } }, undefined, undefined],
  ])(
    "observes display priority in complete and extra records (%j)",
    (metadata, full, partial) => {
      const wire = PostListFromJSON({
        order: [root],
        posts: {
          [root]: { ...post, metadata },
          [reply]: { ...post, id: reply, metadata },
        },
      });
      const [ordered, extra] = channelPostChanges(channel, wire);
      expect(ordered).toMatchObject({ kind: "save", id: root });
      expect(extra).toMatchObject({ kind: "save", id: reply });
      for (const [row, observed] of [
        [ordered, full],
        [extra, partial],
      ] as const) {
        if (observed === undefined)
          expect(row).not.toHaveProperty("displayPriority");
        else expect(row).toHaveProperty("displayPriority", observed);
      }
    },
  );
  it.each([
    [undefined, { kind: "none" }],
    [{ other: "data" }, { kind: "none" }],
    [
      { ai_generated_by: post.props.ai_generated_by },
      {
        kind: "source",
        userId: post.props.ai_generated_by,
        hasUsername: false,
      },
    ],
    [
      {
        ai_generated_by: post.props.ai_generated_by,
        ai_generated_by_username: "",
      },
      {
        kind: "source",
        userId: post.props.ai_generated_by,
        hasUsername: false,
      },
    ],
    [
      post.props,
      { kind: "source", userId: post.props.ai_generated_by, hasUsername: true },
    ],
    [{ ai_generated_by_username: "unmatched" }, undefined],
    [
      {
        ai_generated_by: post.props.ai_generated_by,
        ai_generated_by_username: false,
      },
      undefined,
    ],
    [
      { ai_generated_by: "bad-id", ai_generated_by_username: "mismatch" },
      undefined,
    ],
    [{ ai_generated_by: null }, undefined],
    ["malformed", undefined],
  ])(
    "keeps only the display shape of AI attribution (%j)",
    (props, observed) => {
      const wire = PostListFromJSON({
        order: [root],
        posts: { [root]: { ...post, props } },
      });
      const change = channelPostChange(channel, root, wire.posts?.[root] ?? {});
      if (observed === undefined)
        expect(change).not.toHaveProperty("aiAttribution");
      else expect(change).toHaveProperty("aiAttribution", observed);
      expect(change).not.toHaveProperty("props");
      expect(JSON.stringify(change)).not.toContain("fixture-ai");
    },
  );
  it("rejects the page when a dictionary key, channel or scalar field is invalid", () => {
    for (const broken of [
      { id: root },
      { channel_id: "x".repeat(26) },
      { root_id: reply },
      { user_id: "bad" },
      { delete_at: -1 },
      { update_at: 1.5 },
      { is_pinned: "true" },
      { message_source: 42 },
    ]) {
      expect(() =>
        changes({ [root]: post, [reply]: { ...post, id: reply, ...broken } }),
      ).toThrow(TypeError);
    }
  });
});

it("a later publication with an older commit cannot restore a retired reminder", () => {
  const unavailable: Pick<
    LocalPost,
    "type" | "updateAt" | "reminderTarget" | "reminderObservation"
  > = {
    type: "reminder",
    updateAt: 123,
    reminderTarget: { kind: "unavailable" as const },
    reminderObservation: "9007199254740993",
  };
  const target = {
    kind: "target" as const,
    postId: "x".repeat(26),
    teamName: "north",
  };
  const late = {
    ...unavailable,
    updateAt: 124,
    reminderTarget: target,
    reminderObservation: "9007199254740992",
  };
  const newerTarget = { ...late, reminderUpdateAt: 124 };
  const oldTarget = { ...unavailable, reminderUpdateAt: 123 };
  for (const [first, second] of [
    [oldTarget, newerTarget],
    [newerTarget, oldTarget],
  ]) {
    expect(mergePostObservation(first, second, "refresh")).toMatchObject({
      reminderTarget: target,
      reminderUpdateAt: 124,
      reminderObservation: late.reminderObservation,
    });
  }
  const preserved = mergePostObservation(unavailable, late, "refresh");
  expect(preserved).toMatchObject({
    updateAt: 124,
    reminderTarget: unavailable.reminderTarget,
    reminderObservation: unavailable.reminderObservation,
  });
  expect(
    mergePostObservation(
      preserved,
      { ...late, reminderObservation: undefined },
      "refresh",
    ),
  ).toEqual(preserved);
  expect(
    mergePostObservation(
      preserved,
      { ...late, updateAt: 122, reminderObservation: "9007199254740994" },
      "refresh",
    ),
  ).toMatchObject({
    updateAt: 124,
    reminderTarget: target,
    reminderObservation: "9007199254740994",
  });
});
