import { expect, test } from "vitest";
import { PostFromJSON } from "../../vendor/mattermost/index.js";
import { receivedIntegrationCards } from "./integration-cards.ts";

const embed = { type: "message_attachment" };

test("observation depends on the embed coverage, including when attachments were cleared", () => {
  const props = { attachments: [{ title: "Verification" }] };
  const withoutEmbed = PostFromJSON({
    message: "",
    type: "slack_attachment",
    props,
    metadata: {},
  });
  expect(receivedIntegrationCards(withoutEmbed, "partial")).toBeUndefined();
  expect(receivedIntegrationCards(withoutEmbed, "complete")).toEqual([]);

  const withEmbed = PostFromJSON({
    message: "Build complete",
    type: "",
    props,
    metadata: { embeds: [embed] },
  });
  expect(receivedIntegrationCards(withEmbed, "partial")).toEqual([
    { title: "Verification", fields: [] },
  ]);
  for (const attachments of [[], null, undefined, "invalid"]) {
    expect(
      receivedIntegrationCards(
        { ...withEmbed, props: { attachments } },
        "complete",
      ),
    ).toEqual([]);
  }
  const linkFirst = PostFromJSON({
    props,
    metadata: { embeds: [{ type: "link" }, embed] },
  });
  expect(receivedIntegrationCards(linkFirst, "complete")).toEqual([]);
});

test("invalid optional data stays local and only matching image metadata is copied", () => {
  const body =
    "  **Build ready**\n\n[Report](https://example.test/build?a=1&b=2)\n";
  const icon = "https://assets.example.test/icon.png";
  const image = "https://assets.example.test/image.png";
  const thumb = "https://assets.example.test/thumb.png";
  const decoded = PostFromJSON({
    props: {
      attachments: [
        null,
        {
          title: "Report",
          title_link: 1,
          text: body,
          author_icon: icon,
          image_url: image,
          thumb_url: thumb,
          footer_icon: "__proto__",
          fields: [
            { title: "Phase", value: "`tests`", short: true },
            ["malformed"],
            { title: "Failures", value: 0, short: "true" },
            { title: "Pending", value: { secret: "field secret" } },
            { value: "Title is optional" },
          ],
          actions: [
            {
              integration: { url: "private URL", context: "private context" },
              cookie: "private cookie",
            },
          ],
          unknown: "unknown value",
        },
        { fallback: "Excerpt source", fields: { malformed: true } },
      ],
    },
    metadata: {
      embeds: [embed],
      images: {
        [icon]: { width: 4, height: 3, format: "png", frame_count: 0 },
        [image]: { width: "4", height: 3 },
        [thumb]: { width: 20, height: 10, format: [], frame_count: -1 },
        unrelated: { width: 8, height: 6, format: "png" },
      },
    },
  });
  const cards = receivedIntegrationCards(decoded, "complete");
  expect(cards).toEqual([
    {
      title: "Report",
      text: body,
      fields: [
        { title: "Phase", value: "`tests`", short: true },
        { title: "Failures", value: "0", short: false },
        { title: "Pending", short: false },
        { value: "Title is optional", short: false },
      ],
      authorIcon: {
        url: icon,
        metadata: { width: 4, height: 3, format: "png", frameCount: 0 },
      },
      image: { url: image },
      thumbnail: { url: thumb, metadata: { width: 20, height: 10 } },
      footerIcon: { url: "__proto__" },
    },
    { fallback: "Excerpt source", fields: [] },
  ]);
  expect(JSON.stringify(cards)).not.toMatch(
    /private|unknown value|field secret|unrelated/u,
  );
});

test("uses the first server embed and its chosen site image", () => {
  const result = receivedIntegrationCards(
    {
      metadata: {
        embeds: [
          {
            type: "opengraph",
            url: "https://site.test/a",
            data: {
              title: "Title",
              site_name: "Site",
              description: "Body",
              images: [
                { url: "https://site.test/far", width: 800, height: 640 },
                { secure_url: "https://site.test/icon", width: 80, height: 80 },
              ],
            },
          },
          { type: "image", url: "https://site.test/later" },
        ],
      },
    },
    "complete",
  );
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({
    linkPreview: { kind: "opengraph", href: "https://site.test/a" },
    title: "Title",
    authorName: "Site",
    image: { url: "https://site.test/far" },
  });
  expect(
    receivedIntegrationCards(
      {
        metadata: {
          embeds: [
            { type: "link", url: "https://site.test/bare" },
            { type: "image", url: "https://site.test/later" },
          ],
        },
      },
      "complete",
    ),
  ).toEqual([]);
});
test("persists only the quote reference, even if the server provided the whole source", () => {
  const data = {
    post_id: "p".repeat(26),
    channel_id: "c".repeat(26),
    team_name: "sever",
    channel_type: "P",
    channel_display_name: "Old room",
    post: { message: "Private quote" },
  };
  const cards = receivedIntegrationCards(
    { metadata: { embeds: [{ type: "permalink", data }] } },
    "complete",
  );
  expect(cards[0]?.linkPreview).toMatchObject({
    kind: "permalink",
    postId: data.post_id,
    channelId: data.channel_id,
  });
  expect(JSON.stringify(cards)).not.toContain("Private quote");
  expect(
    receivedIntegrationCards({ metadata: { embeds: [] } }, "complete"),
  ).toEqual([]);
  expect(receivedIntegrationCards({}, "partial")).toBeUndefined();
});

test("projects published controls in order without integration credentials or button options", () => {
  const post = PostFromJSON({
    metadata: { embeds: [embed] },
    props: {
      attachments: [
        {
          actions: [
            {
              id: "1234",
              name: "Ann",
              cookie: "secret",
              integration: { url: "private", context: { value: "private" } },
              options: [{ text: "private", value: "private" }],
            },
            {
              id: "qa-2",
              type: "button",
              name: "Approve",
              disabled: true,
              style: "success",
              tooltip: "Already approved",
            },
            {
              id: "stage_3",
              type: "select",
              name: "Stage",
              options: [
                { text: "Alpha", value: "a", cookie: "private" },
                null,
                { value: "a" },
                { text: "Beta", value: "b" },
              ],
              default_option: "b",
            },
          ],
        },
        {
          actions: [
            {
              id: "who",
              type: "select",
              name: "Assignee",
              data_source: "users",
            },
            {
              id: "where",
              type: "select",
              name: "Channel",
              data_source: "channels",
              disabled: true,
            },
          ],
        },
      ],
    },
  });
  const cards = receivedIntegrationCards(post, "complete");
  expect(cards.map((card) => card.actions)).toEqual([
    [
      { id: "1234", name: "Ann", kind: "button", disabled: false },
      {
        id: "qa-2",
        name: "Approve",
        kind: "button",
        disabled: true,
        style: "success",
        tooltip: "Already approved",
      },
      {
        id: "stage_3",
        name: "Stage",
        kind: "options",
        disabled: false,
        options: [
          { text: "Alpha", value: "a" },
          { text: "Beta", value: "b" },
        ],
        defaultOption: "b",
      },
    ],
    [
      { id: "who", name: "Assignee", kind: "users", disabled: false },
      { id: "where", name: "Channel", kind: "channels", disabled: true },
    ],
  ]);
  expect(JSON.stringify(cards)).not.toMatch(
    /secret|cookie|integration|private/u,
  );
});

test("drops ambiguous and unusable controls without losing their neighbors", () => {
  const cards = receivedIntegrationCards(
    PostFromJSON({
      metadata: { embeds: [embed] },
      props: {
        attachments: [
          {
            text: "Note",
            actions: [
              null,
              { name: "Missing ID" },
              { id: "same" },
              { id: "../x", name: "Invalid" },
              { id: "unknown", type: "other", name: "Unknown" },
              {
                id: "empty",
                type: "select",
                name: "Empty",
                options: [{ text: "No value" }],
              },
              {
                id: "source",
                type: "select",
                name: "Source",
                data_source: "other",
              },
            ],
          },
          {
            actions: [
              { id: "same", name: "Wrong target" },
              { id: "ok", name: "Okay", style: "url(https://example.test)" },
              { id: "other", name: "Other", style: "#abc" },
              {
                id: "option",
                type: "select",
                name: "Choose",
                options: [{ text: "One", value: "1" }],
                default_option: "One",
              },
            ],
          },
        ],
      },
    }),
    "complete",
  );
  expect(cards[0].text).toBe("Note");
  expect(cards[0].actions).toBeUndefined();
  expect(cards[1].actions).toEqual([
    { id: "ok", name: "Okay", kind: "button", disabled: false },
    {
      id: "other",
      name: "Other",
      kind: "button",
      disabled: false,
      style: "#abc",
    },
    {
      id: "option",
      name: "Choose",
      kind: "options",
      disabled: false,
      options: [{ text: "One", value: "1" }],
    },
  ]);
});

test.each([
  { actions: [{ disabled: "true" }] },
  { actions: [{ options: [{ value: 1 }] }] },
  { actions: [{ integration: { context: "wrong" } }] },
  { title: 123 },
  { fields: [{ title: 42 }] },
  { fields: [{ short: 1 }] },
  { fields: [{ short: null }] },
  { id: 2 ** 64 },
  { id: 0.5 },
])(
  "rejects an undecodable attachment before counting action IDs (%j)",
  (malformed) => {
    const { actions = [], ...fields } = malformed as { actions?: unknown[] };
    const cards = receivedIntegrationCards(
      PostFromJSON({
        metadata: { embeds: [embed] },
        props: {
          attachments: [
            {
              text: "Keep the text",
              ...fields,
              actions: [
                { id: "duplicate", name: "Not available" },
                { id: "bad", name: "Unreachable" },
                ...actions,
              ],
            },
            {
              actions: [
                { id: "duplicate", name: "Available", style: "buttonBg" },
                { id: "two", name: "Later", style: "notAColor" },
              ],
            },
          ],
        },
      }),
      "complete",
    );
    expect(cards[0].text).toBe("Keep the text");
    expect(cards[0].actions).toBeUndefined();
    expect(cards[1].actions).toEqual([
      {
        id: "duplicate",
        kind: "button",
        name: "Available",
        style: "buttonBg",
        disabled: false,
      },
      { id: "two", kind: "button", name: "Later", disabled: false },
    ]);
  },
);

test("a large attachment ID still owns its actions and shadows duplicate IDs", () => {
  const cards = receivedIntegrationCards(
    PostFromJSON({
      metadata: { embeds: [embed] },
      props: {
        attachments: [
          {
            id: 2 ** 53,
            fields: [
              { short: "TrUe" },
              { short: "FALSE" },
              { short: false },
              {},
            ],
            actions: [
              { id: "keep", name: "Keep" },
              { id: "same", name: "First" },
            ],
          },
          { text: "Other", actions: [{ id: "same", name: "Second" }] },
        ],
      },
    }),
    "complete",
  );
  expect(cards[0].actions?.map((action) => action.id)).toEqual(["keep"]);
  expect(cards[1].actions).toBeUndefined();
});
