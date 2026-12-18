import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, IncomingMessage } from "node:http";
import { type AddressInfo, connect, Socket } from "node:net";
import { PassThrough } from "node:stream";
import { type TestContext, test } from "node:test";
import { readThreadPage } from "../../src/mattermost/thread-page.ts";
import { Configuration, PostsApi } from "../../vendor/mattermost/index.js";
import {
  assertTypingResumeReads,
  openChannelEventFixture,
} from "./open-channel-event-fixture.ts";

test("the signed command receipt waits for the browser WebSocket", async () => {
  const fixture = openChannelEventFixture();
  const reply = fixture.commandReply();
  const req = new IncomingMessage(new Socket());
  req.url = "/browser-action-check/api/v4/websocket";
  req.headers = {
    authorization: "Bearer fixture-browser-action",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
  };
  const socket = new PassThrough();
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => chunks.push(chunk));
  assert(fixture.upgrade(req, socket));
  await reply;
  const output = Buffer.concat(chunks).toString();
  assert.match(output, /"event":"hello".*"event":"ephemeral_message"/su);
  assert.match(output, /The fixture received the confirmed repeat\./u);
  socket.destroy();
});

test("signed typing counts a superseded reconnect read whether or not its abort beats HTTP", () => {
  const cancelled = { outcome: "cancelled" };
  const completed = { outcome: "completed" };
  const observed = [cancelled, cancelled, completed];
  for (const arrived of [1, 2, 3])
    assertTypingResumeReads(12, 12 + arrived, observed);
  assert.throws(() => assertTypingResumeReads(12, 16, observed));
  assert.throws(() =>
    assertTypingResumeReads(12, 15, [completed, completed, completed]),
  );
  assert.throws(() => assertTypingResumeReads(12, 12, observed));
  assert.throws(() => assertTypingResumeReads(12, 14, [cancelled, cancelled]));
  assert.throws(() => assertTypingResumeReads(14, 15, [completed]));
});

async function signedSocket(port: number, path: string) {
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  socket.write(
    [
      `GET ${path}/websocket HTTP/1.1`,
      `Host: localhost:${port}`,
      "Authorization: Bearer fixture-second-session",
      "Connection: Upgrade",
      "Upgrade: websocket",
      "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      "",
      "",
    ].join("\r\n"),
  );
  const [upgrade] = await once(socket, "data");
  assert.match(upgrade.toString(), /^HTTP\/1\.1 101/u);
  return socket;
}

function captureSignedFrames(
  t: TestContext,
  fixture: ReturnType<typeof openChannelEventFixture>,
  path: string,
  writes: Buffer[],
) {
  const socket = new PassThrough();
  const req = new IncomingMessage(new Socket());
  socket.on("data", (chunk: Buffer) => writes.push(chunk));
  t.after(() => {
    socket.destroy();
    req.destroy();
  });
  req.url = `${path}/websocket`;
  req.headers = {
    authorization: "Bearer fixture-second-session",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
  };
  assert(fixture.upgrade(req, socket));
}

test("keeps the signed root deletion ahead of an overlapping thread read in the focus fixture", async (t) => {
  const fixture = openChannelEventFixture();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!(await fixture.handle(req, res, url))) res.writeHead(500).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const port = (server.address() as AddressInfo).port;
  const read = (path: string) =>
    fetch(`http://127.0.0.1:${port}/team/chat/secondary/api/v4/${path}`, {
      headers: { Authorization: "Bearer fixture-second-session" },
    });
  const step = (name: string) => fixture.control(`event-window-${name}`);
  const root = "a".repeat(26);
  const reply = "q".repeat(26);
  const exact = `posts/${root}/thread?direction=down&collapsedThreads=false`;

  assert.equal((await read("config/client?format=old")).status, 503);
  assert.equal((await read("license/client?format=old")).status, 503);
  const unreadAccount = await fetch(
    `http://127.0.0.1:${port}/team/chat/secondary/unread/api/v4/users/me/teams`,
    {
      headers: { Authorization: "Bearer fixture-second-session" },
    },
  );
  assert.equal(unreadAccount.status, 503);
  await step("flat");
  const frames: Buffer[] = [];
  captureSignedFrames(t, fixture, "/team/chat/secondary/api/v4", frames);
  await step("first");
  const history = read(`channels/${"c".repeat(26)}/posts`);
  await step("during");
  await (await history).json();
  await step("reply");
  assert.equal((await read(exact)).status, 200);

  await step("delete-root");
  // HTTP can reach the app while its WebSocket notice is still in flight.
  const overlap = read(exact);
  const channel = await read(`channels/${"c".repeat(26)}/posts`);
  const page = await channel.json();
  assert(!page.posts[root] && !page.posts[reply]);
  await step("root-deletion-observed");
  assert.equal((await overlap).status, 404);
  assert.equal((await read(exact)).status, 404);
  assert.equal((await read(`posts/${reply}`)).status, 404);

  const before = frames.length;
  await step("revoke");
  assert.equal(frames.length, before + 1);
  // eventTextFrame writes one unmasked text frame per write.
  const frame = frames[before];
  const event = JSON.parse(frame.toString("utf8", frame[1] === 126 ? 4 : 2));
  assert.equal(event.event, "posted");
  const post = JSON.parse(event.data.post);
  assert.match(post.id, /^[a-z0-9]{26}$/u);
  assert.equal(post.channel_id, "c".repeat(26));
  // A missing event post alone must not stand in for the channel refusal.
  assert.equal((await read(`posts/${post.id}`)).status, 404);
  assert.equal((await read(`channels/${post.channel_id}/posts`)).status, 403);
  assert.equal((await read(`channels/${"j".repeat(26)}/posts`)).status, 200);
});

test("the signed emoji fixture waits for CRT even when the new config trails the inherited flat read", async (t) => {
  const fixture = openChannelEventFixture();
  let policyHeld = false;
  let arrived!: () => void;
  let release!: () => void;
  const requestWaiting = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const policyResponse = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (policyHeld && url.pathname.endsWith("/config/client")) {
      arrived();
      await policyResponse;
    }
    if (!(await fixture.handle(req, res, url))) res.writeHead(500).end();
  });
  server.on("upgrade", (req, socket) => {
    if (!fixture.upgrade(req, socket)) socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const path = "/team/chat/secondary/api/v4";
  const authorization = "Bearer fixture-second-session";
  const fetchSigned = (request: string) =>
    fetch(`http://127.0.0.1:${port}${path}${request}`, {
      headers: { Authorization: authorization },
    });
  const read = async (request: string) => {
    const response = await fetchSigned(request);
    assert.equal(response.status, 200);
    return await response.json();
  };
  const history = `/channels/${"c".repeat(26)}/posts`;
  const step = (name: string) => fixture.control(`event-window-${name}`);
  let socket: ReturnType<typeof connect> | undefined;
  t.after(() => {
    release();
    socket?.destroy();
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });

  await step("flat");
  assert.equal((await read("/config/client")).CollapsedThreads, "disabled");
  await step("emoji");
  policyHeld = true;
  const config = read("/config/client");
  await requestWaiting;
  // A cached flat view can request both the root and reply before CRT is read.
  assert.deepEqual(
    (await read(`${history}?collapsedThreads=false`)).order,
    [],
    "Startup with the inherited flat view must not expose the emoji reply",
  );
  release();
  assert.equal((await config).CollapsedThreads, "always_on");
  assert.deepEqual((await read(`${history}?collapsedThreads=true`)).order, []);
  await assert.rejects(step("emoji-content"), /must be ready/);

  socket = await signedSocket(port, path);
  await step("ready");
  await step("emoji-content");
  const root = "a".repeat(26);
  const reply = "q".repeat(26);
  assert.deepEqual((await read(`${history}?collapsedThreads=true`)).order, [
    root,
  ]);
  const thread = await read(`/posts/${root}/thread`);
  assert.deepEqual(thread.order, [root, reply]);
  assert.match(thread.posts[reply].message, /:aurora2:/u);

  const night = fetchSigned(`/emoji/${"h".repeat(26)}/image`);
  await step("emoji-held");
  await step("emoji-release");
  assert.equal((await night).status, 200);
  await step("emoji-root-rendered");
  assert.equal(
    (await fetchSigned(`/emoji/${"i".repeat(26)}/image`)).status,
    200,
  );
  const missing = fetchSigned("/emoji/name/missing-aurora");
  await step("emoji-first-thread-rendered");
  await step("emoji-release-missing");
  const response = await missing;
  assert.equal(response.status, 404);
  assert.equal((await response.json()).id, "app.emoji.get_by_name.no_result");
  await step("complete");
});

test("the minimized workspace serves the ordinary latest-first reply window", async (t) => {
  const fixture = openChannelEventFixture();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!(await fixture.handle(req, res, url))) res.writeHead(500).end();
  });
  server.on("upgrade", (req, socket) => {
    if (!fixture.upgrade(req, socket)) socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let socket: ReturnType<typeof connect> | undefined;
  t.after(() => {
    socket?.destroy();
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const port = (server.address() as AddressInfo).port;
  const api = new PostsApi(
    new Configuration({
      basePath: `http://127.0.0.1:${port}/team/chat/background`,
      headers: { Authorization: "Bearer fixture-second-session" },
    }),
  );
  await fixture.control("event-window-background");
  socket = await signedSocket(port, "/team/chat/background/api/v4");
  await fixture.control("event-window-background-root");
  const scope = {
    channelId: "c".repeat(26),
    rootId: "a".repeat(26),
    collapsedThreads: true,
  };
  const latest = await readThreadPage(api, {
    ...scope,
    direction: "up",
    perPage: 2,
  });
  assert.equal(latest.kind, "page");
  assert.deepEqual(
    latest.replies.map(({ createAt }) => createAt),
    [118, 117],
  );
  assert(latest.next);
  const down = await readThreadPage(api, {
    ...scope,
    direction: "down",
    cursor: latest.next,
  });
  assert.equal(down.kind, "page");
  assert.deepEqual(
    down.replies.map(({ createAt }) => createAt),
    [118],
  );
  assert.equal(down.next, null);
});

test("the foreground event fixture separates REST startup from the fresh socket sweep", async (t) => {
  const fixture = openChannelEventFixture();
  const writes: Buffer[] = [];
  let writesAtDelta: number | undefined;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.searchParams.has("since")) writesAtDelta = writes.length;
    if (!(await fixture.handle(req, res, url))) res.writeHead(500).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const path = "/team/chat/secondary/api/v4";
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await fixture.control("event-window-begin");
  captureSignedFrames(t, fixture, path, writes);
  assert.equal(writes.length, 1);
  assert.match(writes[0].toString(), /^HTTP\/1\.1 101.*\r\n\r\n$/s);
  const response = await fetch(
    `http://127.0.0.1:${port}${path}/channels/${"j".repeat(26)}/posts?since=1`,
    { headers: { Authorization: "Bearer fixture-second-session" } },
  );
  assert.equal(response.status, 200);
  await response.json();
  assert.equal(writesAtDelta, 1);
  assert.equal(writes.length, 2);
  assert.match(writes[1].toString(), /"event":"hello"/);
});

test("the unread head injects a 503 only after an Android Activity driver attaches", async (t) => {
  let driver: ((visible: boolean) => Promise<void>) | undefined;
  const fixture = openChannelEventFixture(() => driver);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!(await fixture.handle(req, res, url))) res.writeHead(500).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = (server.address() as AddressInfo).port;
  const head = () =>
    fetch(
      `http://127.0.0.1:${port}/team/chat/secondary/api/v4/channels/${"c".repeat(26)}/posts?collapsedThreads=false`,
      {
        headers: { Authorization: "Bearer fixture-second-session" },
        signal: AbortSignal.timeout(2000),
      },
    );
  for (const android of [false, true]) {
    if (android) driver = async () => {};
    await fixture.control("event-window-unread");
    const held = fixture.control("event-window-unread-own");
    if (android) {
      const first = await head();
      assert.equal(first.status, 503);
      await first.json();
    }
    const accepted = head();
    await held;
    await fixture.control("event-window-unread-batch");
    const response = await accepted;
    assert.equal(response.status, 200);
    await response.json();
  }
});
