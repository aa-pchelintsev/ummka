import assert from "node:assert/strict";
import { accountPostCollections } from "../../../src/mattermost/account-post-collections.ts";
import { accountSearch } from "../../../src/mattermost/account-search.ts";
import { executeCardAction } from "../../../src/mattermost/execute-card-action.ts";
import { receivedIntegrationCards } from "../../../src/mattermost/integration-cards.ts";
import { accountCollectionActions } from "../../../src/mattermost/post-collection-actions.ts";
import {
  Configuration,
  type Post,
  PostFromJSON,
  PostsApi,
} from "../../../vendor/mattermost/index.js";
import { subscribe } from "./event-stream.ts";

export async function checkIntegrationCards(
  base: string,
  sendPersonal: (body: object) => Promise<Response>,
  reader: { id: string; token: string; roles: string },
  teamId: string,
  channelId: string,
  version: string,
) {
  assert.equal(reader.roles, "system_user");
  const requests: string[] = [];
  const config = new Configuration({
    basePath: base,
    accessToken: reader.token,
    fetchApi: (input, init) => {
      requests.push(new URL(String(input)).pathname);
      return fetch(input, init);
    },
  });
  const posts = new PostsApi(config);
  const collections = accountPostCollections(config, reader.id, (read) =>
    read(),
  );
  const actions = accountCollectionActions(config, reader.id, (write) =>
    write(),
  );
  const title = "Проверка релиза";
  const titleLink = "https://example.test/releases/21";
  const text = "**macOS и Android** · все проверки прошли";
  const pretext = "**Сборка** №21";
  const imageUrl = "http://images.example.test:8099/sample.png";
  const imageMetadata = { width: 4, height: 3, format: "png", frameCount: 0 };
  const marker = "integrationcardfixturemarker";
  const first = {
    title,
    title_link: titleLink,
    text,
    pretext,
    color: "#31aa72",
    author_name: "Сборщик",
    author_link: "https://example.test/builds",
    author_icon: imageUrl,
    image_url: imageUrl,
    thumb_url: imageUrl,
    footer: "CI",
    footer_icon: imageUrl,
    fallback: "Короткий текст релиза",
    fields: [
      { title: "Платформа", value: "`Android`", short: true },
      { title: "Ошибки", value: 0, short: false },
      { title: "Ожидается", value: null },
    ],
    actions: [
      {
        id: "details",
        name: "Details",
        style: "buttonBg",
        disabled: true,
        type: "button",
        integration: {
          url: "http://images.example.test:8099/callback",
          context: { marker: "private fixture value" },
        },
      },
      {
        id: "pick",
        type: "select",
        name: "Stage",
        options: [{ text: "Staging", value: "stg" }],
        default_option: "stg",
        integration: { url: "http://images.example.test:8099/callback" },
      },
    ],
  };
  const second = { title: "Второй отчёт", fallback: "Только выдержка" };
  const create = (message: string, attachments?: object[], rootId?: string) =>
    posts.createPost({
      createPostRequest: {
        channelId,
        message,
        rootId,
        props: attachments && { attachments },
      },
    });
  const plain = await create("Text-only integration fixture control");
  const root = await create(marker, [first, second]);
  assert.ok(root.id);
  const reply = await create("", [first], root.id);
  const cardOnly = await create("", [{ title, text }]);
  assert.ok(reply.id && cardOnly.id && plain.id);
  const checkCard = (post: Post) => {
    const [card, secondCard] = receivedIntegrationCards(post, "complete");
    assert.equal(card.title, title);
    assert.equal(card.titleLink, titleLink);
    assert.equal(card.text, text);
    assert.equal(card.pretext, pretext);
    assert.equal(card.color, first.color);
    assert.equal(card.authorName, first.author_name);
    assert.equal(card.authorLink, first.author_link);
    assert.equal(card.footer, first.footer);
    assert.equal(card.fallback, first.fallback);
    for (const image of [
      card.image,
      card.authorIcon,
      card.thumbnail,
      card.footerIcon,
    ])
      assert.deepEqual(image, { url: imageUrl, metadata: imageMetadata });
    assert.deepEqual(card.fields, [
      { title: "Платформа", value: "`Android`", short: true },
      { title: "Ошибки", value: "0", short: false },
      { title: "Ожидается", value: undefined, short: false },
    ]);
    assert.deepEqual(card.actions, [
      {
        id: "details",
        name: "Details",
        kind: "button",
        disabled: true,
        style: "buttonBg",
        tooltip: undefined,
      },
      {
        id: "pick",
        name: "Stage",
        kind: "options",
        disabled: false,
        options: [{ text: "Staging", value: "stg" }],
        defaultOption: "stg",
      },
    ]);
    assert.doesNotMatch(
      JSON.stringify(card),
      /integration|\/callback|private fixture value|cookie/u,
    );
    if (post.id === root.id) {
      assert.equal(secondCard.title, second.title);
      assert.equal(secondCard.fallback, second.fallback);
      assert.equal(secondCard.text, undefined);
    }
  };

  const history = await posts.getPostsForChannel({ channelId, perPage: 60 });
  const historyRoot = history.posts?.[root.id];
  const historyCardOnly = history.posts?.[cardOnly.id];
  const historyPlain = history.posts?.[plain.id];
  assert.ok(historyRoot && historyCardOnly && historyPlain);
  checkCard(historyRoot);
  assert.equal(historyCardOnly.message, "");
  assert.equal(
    receivedIntegrationCards(historyCardOnly, "complete")[0].text,
    text,
  );
  assert.deepEqual(receivedIntegrationCards(historyPlain, "complete"), []);
  const narrow = await posts.getPostsForChannel({
    channelId,
    before: cardOnly.id,
    perPage: 1,
    collapsedThreads: false,
  });
  assert.deepEqual(narrow.order, [reply.id]);
  const extraRoot = narrow.posts?.[root.id];
  assert.ok(extraRoot);
  checkCard(extraRoot);
  const thread = await posts.getPostThread({ postId: root.id });
  const threadReply = thread.posts?.[reply.id];
  assert.ok(threadReply);
  assert.equal(threadReply.message, "");
  checkCard(threadReply);
  const exact = await posts.getPost({ postId: root.id });
  assert.equal(exact.message, marker);
  checkCard(exact);
  const wireFields = (exact.props as { attachments: (typeof first)[] })
    .attachments[0].fields;
  console.log(
    `Mattermost ${version} integration field values ${JSON.stringify(wireFields.map(({ value }) => value))}.`,
  );

  const search = accountSearch(config, (read) => read());
  const hits = await search.readPostSearchPage({
    teamId,
    terms: marker,
    page: 0,
    isOrSearch: false,
    includeDeletedChannels: false,
    timeZoneOffsetSeconds: 0,
  });
  assert.deepEqual(
    hits.items.map(({ id }) => id),
    [root.id],
  );
  assert.deepEqual(
    hits.items[0].cards,
    receivedIntegrationCards(exact, "complete"),
  );

  await actions.setPostSaved(cardOnly.id, true);
  await actions.setPostPinned(cardOnly.id, true);
  requests.length = 0;
  const saved = await collections.readSavedPosts({ kind: "all" }, 0);
  const pins = await collections.readPinnedChannelPosts(channelId);
  assert.deepEqual(requests, [
    "/api/v4/users/me/posts/flagged",
    `/api/v4/channels/${channelId}/pinned`,
  ]);
  for (const page of [saved, pins]) {
    const row = page.items.find(({ id }) => id === cardOnly.id);
    assert.ok(row);
    assert.equal(row.message, "");
    assert.deepEqual(
      row.cards,
      receivedIntegrationCards(historyCardOnly, "complete"),
    );
  }
  await actions.setPostSaved(cardOnly.id, false);
  await actions.setPostPinned(cardOnly.id, false);

  // The generated scope lacks /posts/ids. Decode its existing wire response with Post.
  const response = await fetch(`${base}/api/v4/posts/ids`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${reader.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([root.id]),
  });
  assert.equal(response.status, 200);
  const [batch] = (await response.json()).map(PostFromJSON);
  assert.equal(batch.id, exact.id);
  assert.equal(batch.updateAt, exact.updateAt);
  assert.ok(batch.props.attachments.length === 2);
  assert.equal(receivedIntegrationCards(batch, "partial"), undefined);

  await posts.patchPost({
    postId: root.id,
    patchPostRequest: { props: { attachments: [] } },
  });
  const cleared = await posts.getPost({ postId: root.id });
  assert.equal(cleared.metadata?.embeds?.[0]?.type, "message_attachment");
  assert.deepEqual(receivedIntegrationCards(cleared, "complete"), []);
  const endpoint = "http://images.example.test:8099/published-action";
  const integration = { url: endpoint };
  const actionId = version === "10.10.1" ? "1234" : "user_1-2";
  const daily = await create("Daily", [
    { actions: [{ type: "button", id: actionId, name: "Ann", integration }] },
  ]);
  assert.ok(daily.id);
  const control = await create(
    "Thread choice",
    [
      {
        actions: [
          {
            type: "select",
            id: "stage",
            name: "Stage",
            options: [
              { text: "Test", value: "dev" },
              { text: "Test", value: "qa" },
            ],
            default_option: "dev",
            integration,
          },
        ],
      },
    ],
    daily.id,
  );
  assert.ok(control.id);
  const menuReply = await posts.getPost({ postId: control.id });
  assert.equal(menuReply.rootId, daily.id);
  const [menu] =
    receivedIntegrationCards(menuReply, "complete")[0].actions ?? [];
  assert.ok(menu?.kind === "options");
  assert.equal(menu.defaultOption, "dev");
  assert.deepEqual(menu.options, [
    { text: "Test", value: "dev" },
    { text: "Test", value: "qa" },
  ]);
  assert.equal(
    (await executeCardAction(posts, daily.id, actionId)).kind,
    "accepted",
  );
  assert.equal((await posts.getPost({ postId: daily.id })).message, "Daily");
  assert.equal(
    (await executeCardAction(posts, control.id, menu.id, menu.options[1].value))
      .kind,
    "accepted",
  );
  assert.equal(
    (await posts.getPost({ postId: control.id })).message,
    "Selection received",
  );
  assert.equal(
    (await executeCardAction(posts, daily.id, "missing")).kind,
    "unavailable",
  );
  const stream = subscribe(base, reader.token, "", 0);
  let privateId: string;
  try {
    await stream.until((frame) => frame.event === "hello");
    const result = await sendPersonal({
      user_id: reader.id,
      post: {
        channel_id: channelId,
        message: "Personal receipt",
        props: {
          attachments: [
            {
              text: "Choose",
              actions: [
                { type: "button", id: "confirm", name: "Confirm", integration },
                {
                  type: "select",
                  id: "stage",
                  name: "Stage",
                  options: [
                    { text: "Sandbox", value: "sandbox" },
                    { text: "Test", value: "qa" },
                  ],
                  integration,
                },
              ],
            },
          ],
        },
      },
    });
    privateId = (await result.json()).id;
    assert.ok(privateId);
    const delivered = await stream.until(
      (frame) =>
        frame.event === "ephemeral_message" &&
        typeof frame.data?.post === "string" &&
        JSON.parse(frame.data.post).id === privateId,
    );
    const raw = delivered.data?.post;
    assert.ok(raw);
    const [confirm, stage] = JSON.parse(raw).props.attachments[0].actions;
    assert.ok(
      confirm.cookie && stage.cookie && confirm.cookie !== stage.cookie,
    );
    assert.equal(
      (
        await executeCardAction(
          posts,
          privateId,
          confirm.id,
          undefined,
          confirm.cookie,
        )
      ).kind,
      "accepted",
    );
    assert.equal(
      (
        await executeCardAction(
          posts,
          privateId,
          stage.id,
          "sandbox",
          stage.cookie,
        )
      ).kind,
      "accepted",
    );
    // The integration runs once on both pins. 10.10.1 then tries to
    // update a persisted post, which a personal message does not have.
    // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/integration_action.go#L266-L286
    assert.equal(
      (await executeCardAction(posts, privateId, stage.id, "qa", stage.cookie))
        .kind,
      version === "10.10.1" ? "unconfirmed" : "accepted",
    );
  } finally {
    await stream.close();
  }
  assert.deepEqual(await (await fetch(endpoint)).json(), [
    { user_id: reader.id, post_id: daily.id, type: "button" },
    { user_id: reader.id, post_id: control.id, type: "select", selected: "qa" },
    { user_id: reader.id, post_id: privateId, type: "button" },
    {
      user_id: reader.id,
      post_id: privateId,
      type: "select",
      selected: "sandbox",
    },
    { user_id: reader.id, post_id: privateId, type: "select", selected: "qa" },
  ]);
  console.log(
    `Mattermost ${version} verified published and personal buttons and selections at the integration.`,
  );
  console.log(
    `Mattermost ${version} verified ordered integration cards in history, thread, direct post, search, Saved and Pins as a normal user, including partial and cleared observations.`,
  );
}
