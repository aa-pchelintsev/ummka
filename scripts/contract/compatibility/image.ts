import { createServer } from "node:http";

// Two 4 x 3 PNGs with different solid colours.
const images = new Map([
  [
    "/sample.png",
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGMQcGiAIwacHAC5BwnB/EwENwAAAABJRU5ErkJggg==",
      "base64",
    ),
  ],
  [
    "/card-second.png",
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGNQD1kFRww4OQAF5A29S8IV0AAAAABJRU5ErkJggg==",
      "base64",
    ),
  ],
]);
// This fixture host is on both compatibility servers' integration allowlist.
// Record only the public fields needed to identify the synthetic command.
const actions: unknown[] = [];
createServer(async (request, response) => {
  if (request.url === "/published-action") {
    if (request.method === "GET") {
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(actions));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const { user_id, post_id, type, context } = JSON.parse(
      Buffer.concat(chunks).toString(),
    );
    actions.push({
      user_id,
      post_id,
      type,
      selected: context?.selected_option,
    });
    const result =
      type === "button" || context?.selected_option === "sandbox"
        ? {}
        : {
            update: {
              message: "Selection received",
              props: { attachments: [] },
            },
          };
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(result));
    return;
  }
  const png = request.url && images.get(request.url);
  if (!png) {
    response.writeHead(404).end();
    return;
  }
  response
    .writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": png.byteLength,
    })
    .end(png);
}).listen(8099, "0.0.0.0");
