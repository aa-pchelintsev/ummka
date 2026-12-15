import assert from "node:assert/strict";
import { publishedPostDocument } from "../../../src/channels/published-post-document.ts";
import { publishedPostExcerpt } from "../../../src/channels/published-post-excerpt.ts";
import { channelHistoryPage } from "../../../src/mattermost/channel-history-page.ts";
import type { PostsApi } from "../../../vendor/mattermost/index.js";

export async function checkPublishedPostDocument(
  account: PostsApi,
  base: string,
  channelId: string,
  version: string,
) {
  const imageUrl = "http://images.example.test:8099/sample.png";
  const table =
    "| Name | Score |\n| :--- | ---: |\n| [**Aurora**](https://example.test/aurora) | 17 | surplus |";
  const adjacentTable = "Work | Score\n--- | ---\n- Follow up | 9\nNext step";
  const message = `# Release notes\n\n> **Ready** &amp; tested\n\n- [x] Read the [notes](https://example.test/notes)\n\nCost &#128; ![**price** \\&copy;](${imageUrl})\n\n${table}\n\n${adjacentTable}`;
  const created = await account.createPost({
    createPostRequest: { channelId, message },
  });
  assert.ok(created.id);
  const request = { channelId, perPage: 20 };
  const page = channelHistoryPage(
    request,
    await account.getPostsForChannel(request),
  );
  assert.ok(page.order.includes(created.id));
  const row = page.changes.find((item) => item.id === created.id);
  assert.ok(row?.kind === "save");
  const proxy = new URL("/api/v4/image", base);
  proxy.searchParams.set("url", imageUrl);
  assert.equal(row.message, message.replace(imageUrl, proxy.href));
  assert.equal(row.messageSource, message);
  // Verify the exact key that the signed native image reader will look up.
  const signed = await account.getPost({ postId: created.id });
  assert.equal(signed.message, row.message);
  assert.ok(
    signed.metadata?.images?.[proxy.href],
    JSON.stringify(Object.keys(signed.metadata?.images ?? {})),
  );
  const document = publishedPostDocument(row);
  assert.deepEqual(document, [
    {
      kind: "heading",
      level: 1,
      children: [{ kind: "text", text: "Release notes" }],
    },
    {
      kind: "quote",
      blocks: [
        {
          kind: "paragraph",
          children: [
            { kind: "strong", children: [{ kind: "text", text: "Ready" }] },
            { kind: "text", text: " & tested" },
          ],
        },
      ],
    },
    {
      kind: "list",
      start: null,
      loose: false,
      items: [
        {
          taskMarker: "[x]",
          blocks: [
            {
              kind: "paragraph",
              children: [
                { kind: "text", text: "Read the " },
                {
                  kind: "linkLabel",
                  showAddress: true,
                  target: { kind: "web", href: "https://example.test/notes" },
                  children: [{ kind: "text", text: "notes" }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      kind: "paragraph",
      children: [
        { kind: "text", text: "Cost € " },
        {
          kind: "imageDescription",
          text: "price &copy;",
          illustration: {
            index: 0,
            markdown: proxy.href,
            width: undefined,
            height: undefined,
            title: undefined,
            linked: undefined,
          },
          target: { kind: "web", href: proxy.href },
        },
      ],
    },
    {
      kind: "table",
      align: ["left", "right"],
      header: [
        [{ kind: "text", text: "Name" }],
        [{ kind: "text", text: "Score" }],
      ],
      rows: [
        [
          [
            {
              kind: "linkLabel",
              showAddress: true,
              target: { kind: "web", href: "https://example.test/aurora" },
              children: [
                {
                  kind: "strong",
                  children: [{ kind: "text", text: "Aurora" }],
                },
              ],
            },
          ],
          [{ kind: "text", text: "17" }],
          [{ kind: "text", text: "surplus" }],
        ],
      ],
    },
    {
      kind: "table",
      align: [null, null],
      header: [
        [{ kind: "text", text: "Work" }],
        [{ kind: "text", text: "Score" }],
      ],
      rows: [
        [
          [{ kind: "text", text: "- Follow up" }],
          [{ kind: "text", text: "9" }],
        ],
      ],
    },
    { kind: "paragraph", children: [{ kind: "text", text: "Next step" }] },
  ]);
  assert.equal(
    publishedPostExcerpt(document),
    "Release notes Ready & tested Read the notes Cost € price &copy; Name Score Aurora 17 surplus Work Score - Follow up 9 Next step",
  );
  console.log(
    `Mattermost ${version} returned the published Markdown post in channel history and preserved its document structure.`,
  );
}
