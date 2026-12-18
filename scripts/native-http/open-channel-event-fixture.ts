import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { json as readJson } from "node:stream/consumers";
import { WebSocketServer } from "ws";
import { channelViewReceipt } from "./account.ts";
import type { AndroidForeground } from "./android-webview.ts";
import { emojiCatalogPng } from "./emoji-catalog-fixture-data.ts";
import { eventTextFrame, upgradeEventSocket } from "./event-socket.ts";

const base = "/team/chat/secondary/api/v4/";
const isolatedBases = {
  unread: "/team/chat/secondary/unread/api/v4/",
  flat: "/team/chat/secondary/flat/api/v4/",
  emoji: "/team/chat/secondary/emoji/api/v4/",
};
const backgroundBase = "/team/chat/background/api/v4/";
const member = "b".repeat(26),
  peer = "p".repeat(26),
  team = "t".repeat(26),
  liveChannel = "c".repeat(26),
  otherChannel = "j".repeat(26);
const typingChannel = "typingroom0000000000000000";
const one = "a".repeat(26),
  two = "z".repeat(26),
  reply = "q".repeat(26);
const refusalPost = "k".repeat(26);
const typingRoot = "typingroot".padEnd(26, "0"),
  typingReply = "typingreply".padEnd(26, "0"),
  typingArrival = "typingarrival".padEnd(26, "0"),
  typingHeldArrival = "typingheldarrival".padEnd(26, "0"),
  typingBacklogArrival = "typingbacklogarrival".padEnd(26, "0");
const finalTypingActions = ["", typingRoot, typingRoot, typingRoot, typingRoot];
// A superseded WebView request can reach the HTTP server before its abort.
export function assertTypingResumeReads(
  beforeResume: number,
  total: number,
  attempts: readonly { outcome: string }[],
) {
  const arrived = total - beforeResume;
  const completed = attempts.filter(
    (read) => read.outcome === "completed",
  ).length;
  const context = `typing-final: ${beforeResume} signed reads before resume, ${arrived} on resume, browser outcomes: ${attempts.map((read) => read.outcome).join(", ")}`;
  // The pre-resume checks include membership changes and may read the header
  // count as the first policy and the thread take ownership of the editor.
  assert(beforeResume >= 11 && beforeResume <= 13, context);
  assert(
    attempts.length <= 3 && attempts.at(-1)?.outcome === "completed",
    context,
  );
  assert(
    attempts.every(
      (read) => read.outcome === "completed" || read.outcome === "cancelled",
    ),
    context,
  );
  assert(completed <= arrived && arrived <= attempts.length, context);
  // Keep the original cap on effective reads. Only a documented cancellation
  // can account for an extra request observed at the transport boundary.
  assert(beforeResume + completed <= 14, context);
}

function emoji(id: string, name: string) {
  return {
    id,
    name,
    creator_id: peer,
    create_at: 1,
    update_at: 1,
    delete_at: 0,
  };
}

const emojiNight = emoji("h".repeat(26), "aurora_night");
const emojiTwo = emoji("i".repeat(26), "aurora2");
const unrelatedEmoji = emoji("o".repeat(26), "irrelevant_aurora");

function row(
  id: string,
  message: string,
  root = "",
  metadata?: { emojis: ReturnType<typeof emoji>[] },
  channelId = liveChannel,
) {
  return {
    id,
    channel_id: channelId,
    user_id: peer,
    root_id: root,
    type: "",
    hashtags: "",
    is_pinned: false,
    create_at: 100,
    update_at: 100,
    edit_at: 0,
    delete_at: 0,
    message,
    metadata,
  };
}
export function openChannelEventFixture(
  getAndroidForeground?: () => AndroidForeground | undefined,
) {
  const rows = new Map<string, ReturnType<typeof row>>();
  const removedAt = new Map<string, number>();
  let active = false,
    collapsed = true,
    seq = 0,
    reads = 0,
    submitAttempts = 0,
    initialReads = 0;
  let otherChangeReads = 0;
  const heldHellos = new Set<() => void>();
  let channel = liveChannel;
  let socket: Duplex | undefined;
  let browserSocket: Duplex | undefined;
  let queue = "e".repeat(26);
  let lostTypingQueue: string | undefined;
  let typingReplay: { through: number; pong?: () => void } | undefined;
  const completed: string[] = [];
  const frames: Buffer[] = [];
  let resumed = 0;
  let exactReads = 0;
  let lastMode: boolean | undefined;
  let respond: (() => void) | undefined;
  let awaiting = false;
  let cancelled = false;
  let separateLatest = false;
  let scenario: "crt" | "flat" | "unread" | "emoji" | "typing" | "background" =
    "crt";
  const typingSocket = new WebSocketServer({
    noServer: true,
    clientTracking: false,
  });
  const typingActions: unknown[] = [];
  let typingReadsBeforeResume = 0;
  let typingReadsBeforeBacklog = 0;
  let typingReadsAfterActivation = 0;
  let typingMembers = 2,
    typingConnections = 0,
    typingPings = 0,
    typingReads = 0,
    holdTypingStats = false,
    typingEnabled = true;
  let releaseTypingStats: (() => void) | undefined;
  let typingStep = "typing";
  let typingConfigReads = 0;
  let typingConfigReadsAtFirstSocket = 0;
  let configReadsBeforeChange = 0;
  let holdTypingConfig = false;
  let releaseTypingConfig: (() => void) | undefined;
  let socketConnects: number[] = [];
  let backgroundEditReads = 0;
  const emojiRequests: string[] = [];
  let emojiReady = false;
  const expectedEmojiRequests = [
    "image:aurora2",
    "image:aurora_night",
    "name:missing-aurora",
  ];
  function checkPublishedEmojiGets(visits: number) {
    // WebViews may refetch no-store images when the thread mounts. The root
    // and reply may each load the night emoji once for each visit.
    assert.deepEqual([...new Set(emojiRequests)].sort(), expectedEmojiRequests);
    const count = (name: string) =>
      emojiRequests.filter((item) => item === name).length;
    assert.equal(count("name:missing-aurora"), 1);
    assert.ok(count("image:aurora2") <= visits);
    assert.ok(count("image:aurora_night") <= 1 + 2 * visits);
  }
  let releaseEmoji: (() => void) | undefined;
  let releaseMissingEmoji: (() => void) | undefined;
  let channelDenied = false;
  let refuseUnreadHead = false;
  let threadReads: { query: string; root: boolean; reply: boolean }[] = [];
  let pendingRootDeletion: Promise<void> | undefined;
  let releaseRootRefusal: (() => void) | undefined;
  let holdUnreadOwn = false;
  let releaseUnreadOwn: (() => void) | undefined;
  let installationBase = base;
  function assertReplacementRefresh() {
    const reads = typingConfigReads - configReadsBeforeChange;
    assert.equal(
      reads,
      1,
      `${typingStep}: expected exactly one GET config/client after replacing the WebSocket queue, observed ${reads} (total ${configReadsBeforeChange} -> ${typingConfigReads}, connection ${typingConnections}).`,
    );
  }
  function emit(
    kind: string,
    post: ReturnType<typeof row>,
    audience: { mentions?: unknown } = {},
  ) {
    frames.push(
      eventTextFrame(
        JSON.stringify({
          event: kind,
          seq: ++seq,
          broadcast: { channel_id: channel },
          data: { post: JSON.stringify(post), ...audience },
        }),
      ),
    );
    socket?.write(frames[frames.length - 1]);
  }
  function deactivateGuests() {
    assert(socket);
    const changed = eventTextFrame(
      JSON.stringify({
        event: "guests_deactivated",
        seq: ++seq,
        data: {},
        broadcast: { user_id: "", team_id: "", channel_id: "" },
      }),
    );
    frames.push(changed);
    socket.write(changed);
  }
  function typingPolicyChanged(enabled: boolean) {
    typingEnabled = enabled;
    const change = eventTextFrame(
      JSON.stringify({
        event: "config_changed",
        seq: ++seq,
        data: { config: { EnableUserTypingMessages: String(enabled) } },
        broadcast: { user_id: "", team_id: "", channel_id: "" },
      }),
    );
    frames.push(change);
    socket?.write(change);
  }
  function remove(post: ReturnType<typeof row>) {
    removedAt.set(post.id, post.create_at);
    rows.delete(post.id);
  }
  async function until<T>(check: () => T, detail: string | (() => string)) {
    const deadline = Date.now() + 5000;
    for (let result = check(); ; result = check()) {
      if (result) return result;
      if (Date.now() >= deadline)
        assert.fail(typeof detail === "function" ? detail() : detail);
      await new Promise((resolve) => setTimeout(resolve, 8));
    }
  }
  function list(ids: string[]) {
    const objects = Object.fromEntries(
      ids.map((id) => {
        const post = rows.get(id);
        assert(post);
        const replies = [...rows.values()].filter((row) => row.root_id === id);
        return [
          id,
          {
            ...post,
            reply_count: replies.length,
            last_reply_at: replies.length ? 100 : 0,
            participants: [],
          },
        ];
      }),
    );
    return {
      order: ids,
      posts: objects,
      prev_post_id: "",
      next_post_id: "",
      first_inaccessible_post_time: 0,
    };
  }
  return {
    async commandReply() {
      const peer = await until(
        () => (browserSocket?.writable ? browserSocket : undefined),
        "Missing signed browser channel socket",
      );
      const user_id = "f".repeat(26),
        channel_id = "c".repeat(26);
      const post = {
        type: "system_ephemeral",
        id: "repeat".padEnd(26, "0"),
        channel_id,
        user_id,
        create_at: Date.now(),
        message: "The fixture received the confirmed repeat.",
        props: {},
      };
      peer.write(
        eventTextFrame(
          JSON.stringify({
            event: "ephemeral_message",
            seq: 1,
            broadcast: { channel_id, user_id },
            data: { post: JSON.stringify(post) },
          }),
        ),
      );
    },
    upgrade(req: IncomingMessage, peerSocket: Duplex) {
      const url = new URL(req.url ?? "/", "https://fixture.test");
      const { pathname } = url;
      if (pathname === "/browser-action-check/api/v4/websocket") {
        assert.equal(
          req.headers.authorization,
          "Bearer fixture-browser-action",
        );
        browserSocket = peerSocket;
        assert.equal(req.headers.cookie, undefined);
        upgradeEventSocket(req, peerSocket);
        peerSocket.write(
          eventTextFrame(
            JSON.stringify({
              event: "hello",
              seq: 0,
              data: { connection_id: "l".repeat(26) },
              broadcast: {},
            }),
          ),
        );
        return true;
      }
      if (pathname !== `${installationBase}websocket`) return false;
      assert(active);
      peerSocket.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "ECONNRESET") throw error;
      });
      assert.equal(req.headers.authorization, "Bearer fixture-second-session");
      assert.equal(req.headers.cookie, undefined);
      if (scenario === "typing") {
        if (typingConnections === 0) {
          assert(typingConfigReads > 0);
          assert.equal(typingEnabled, true);
          typingConfigReadsAtFirstSocket = typingConfigReads;
          // The signed bootstrap read is already complete. This policy change
          // cannot reach a subscriber before its first server queue exists.
          typingEnabled = false;
          holdTypingConfig = true;
        }
        typingSocket.handleUpgrade(req, peerSocket, Buffer.alloc(0), (ws) => {
          let actions = 0;
          typingConnections++;
          ws.on("message", (bytes, binary) => {
            assert.equal(binary, false);
            const message = JSON.parse(bytes.toString());
            if (message.action === "ping") {
              assert.equal(++typingPings, typingConnections - 1);
              assert.deepEqual(message, { seq: ++actions, action: "ping" });
              const sequence = actions;
              const pong = () =>
                ws.send(
                  JSON.stringify({
                    status: "OK",
                    seq_reply: sequence,
                    data: { text: "pong" },
                  }),
                );
              if (typingReplay) typingReplay.pong = pong;
              else pong();
              return;
            }
            assert.deepEqual(message, {
              seq: ++actions,
              action: "user_typing",
              data: { channel_id: channel, parent_id: message.data?.parent_id },
            });
            typingActions.push(message.data.parent_id);
            ws.send(JSON.stringify({ status: "OK", seq_reply: actions }));
          });
        });
      } else upgradeEventSocket(req, peerSocket);
      socket = peerSocket;
      peerSocket.once("close", () => {
        if (socket === peerSocket) socket = undefined;
      });
      const from = Number(url.searchParams.get("sequence_number"));
      socketConnects.push(from);
      const requestedQueue = url.searchParams.get("connection_id");
      if (requestedQueue === queue) {
        assert(from > 0 && from <= frames.length + 1);
        if (scenario === "typing" && !typingReplay)
          assert.equal(
            from,
            frames.length + 1,
            "The typing test requires a quiet, lossless resume",
          );
        if (typingReplay) assert(from <= typingReplay.through);
        if (from <= frames.length) resumed++;
        for (const frame of frames.slice(from - 1, typingReplay?.through))
          peerSocket.write(frame);
      } else {
        if (lostTypingQueue) {
          assert.equal(requestedQueue, lostTypingQueue);
          assert(from > 0);
        } else assert.equal(from, 0);
        assert.equal(frames.length, 0);
        const hello = eventTextFrame(
          JSON.stringify({
            event: "hello",
            seq: 0,
            data: { connection_id: queue },
            broadcast: {},
          }),
        );
        // This scenario measures two distinct sweeps. Deliver the new queue
        // after REST has reached the last joined channel, in either startup order.
        if ((scenario === "crt" || scenario === "flat") && !otherChangeReads) {
          heldHellos.add(() => {
            if (!peerSocket.destroyed) peerSocket.write(hello);
          });
        } else peerSocket.write(hello);
      }
      return true;
    },
    async control(step: string | null, detail?: string | null) {
      const foregroundAndroid = getAndroidForeground?.();
      if (!step?.startsWith("event-window-")) return false;
      const op = step.slice("event-window-".length);
      if (op === "typing" || scenario === "typing") typingStep = op;
      if (scenario === "flat") console.log("Flat sequence:", op);
      if (scenario === "unread" && op !== "end")
        console.log(`Signed unread fixture: ${op}`);
      if (scenario === "typing")
        console.log(
          `Signed typing fixture: ${op}`,
          JSON.stringify({
            typingReads,
            typingConnections,
            actions: typingActions.length,
            detail,
          }),
        );
      if (
        op === "begin" ||
        op === "flat" ||
        op === "unread" ||
        op === "emoji" ||
        op === "typing" ||
        op === "background"
      ) {
        active = true;
        collapsed = op !== "flat" && op !== "unread";
        scenario = op === "begin" ? "crt" : op;
        installationBase =
          detail === "isolated" &&
          (op === "unread" || op === "flat" || op === "emoji")
            ? isolatedBases[op]
            : op === "background"
              ? backgroundBase
              : base;
        channel = op === "typing" ? typingChannel : liveChannel;
        rows.clear();
        removedAt.clear();
        reads = 0;
        submitAttempts = 0;
        initialReads = 0;
        otherChangeReads = 0;
        heldHellos.clear();
        lastMode = undefined;
        seq = 0;
        queue = "e".repeat(26);
        lostTypingQueue = undefined;
        typingReplay = undefined;
        frames.length = 0;
        resumed = 0;
        exactReads = 0;
        cancelled = false;
        separateLatest = false;
        channelDenied = false;
        refuseUnreadHead = false;
        threadReads = [];
        releaseRootRefusal?.();
        releaseRootRefusal = undefined;
        pendingRootDeletion = undefined;
        emojiReady = false;
        socketConnects = [];
        backgroundEditReads = 0;
        if (op === "typing") {
          const first = row(
            typingRoot,
            "Channel with live typing",
            "",
            undefined,
            channel,
          );
          const second = {
            ...row(
              typingReply,
              "Reply for typing",
              typingRoot,
              undefined,
              channel,
            ),
            create_at: 101,
            update_at: 101,
          };
          rows.set(first.id, first);
          rows.set(second.id, second);
        }
      } else if (op === "typing-first-policy-arrived") {
        await until(
          () => Boolean(releaseTypingConfig),
          "The first signed queue did not start a policy refresh",
        );
        assert.equal(typingConnections, 1);
        assert.equal(typingConfigReads, typingConfigReadsAtFirstSocket + 1);
        assert.deepEqual(typingActions, []);
      } else if (op === "typing-first-policy-release") {
        assert.equal(typingConfigReads, typingConfigReadsAtFirstSocket + 1);
        assert.deepEqual(typingActions, []);
        assert(releaseTypingConfig);
        releaseTypingConfig();
        releaseTypingConfig = undefined;
      } else if (op === "typing-first-policy-enable") {
        assert.equal(typingConfigReads, typingConfigReadsAtFirstSocket + 1);
        assert.deepEqual(typingActions, []);
        console.log(
          "Signed first queue verified one policy refresh and no typing",
        );
        typingPolicyChanged(true);
      } else if (op === "typing-first-policy-confirmed") {
        assert.equal(typingConfigReads, typingConfigReadsAtFirstSocket + 2);
        assert.deepEqual(typingActions, []);
      } else if (
        op === "typing-hold-posts" ||
        op === "typing-hold-join-history" ||
        op === "typing-hold-backlog-history"
      ) {
        assert.equal(scenario, "typing");
        const joining = op === "typing-hold-join-history";
        const backlog = op === "typing-hold-backlog-history";
        assert.deepEqual(
          typingActions,
          backlog
            ? ["", typingRoot, typingRoot]
            : joining
              ? ["", typingRoot]
              : [],
          "unexpected typing before the held history",
        );
        const changed = {
          ...row(
            backlog
              ? typingBacklogArrival
              : joining
                ? typingHeldArrival
                : typingArrival,
            backlog
              ? "History held across a burst"
              : joining
                ? "History before the membership change"
                : "History loaded while typing",
            "",
            undefined,
            channel,
          ),
          create_at: backlog ? 104 : joining ? 103 : 102,
          update_at: backlog ? 104 : joining ? 103 : 102,
        };
        rows.set(changed.id, changed);
        awaiting = true;
        emit("posted", changed);
        await until(() => Boolean(respond), "Missing held history for typing");
      } else if (op === "typing-main") {
        await until(
          () => typingActions.length > 0,
          "No typing while history was held",
        );
        assert.deepEqual(typingActions, [""]);
        assert(respond, "History finished before typing was sent");
        respond();
        respond = undefined;
      } else if (op === "typing-thread") {
        await until(
          () => typingActions.length >= 2,
          "No typing for the thread reply",
        );
        assert.deepEqual(typingActions, ["", typingRoot]);
      } else if (
        op === "typing-join" ||
        op === "typing-leave" ||
        op === "typing-team-leave"
      ) {
        assert.equal(scenario, "typing");
        assert(socket);
        const baseline = typingReads;
        const joined = op === "typing-join";
        const teamDeparture = op === "typing-team-leave";
        if (joined)
          assert(respond, "The prior history receipt must still be held");
        typingMembers = joined ? 3 : 2;
        holdTypingStats = joined;
        const changed = eventTextFrame(
          JSON.stringify({
            event: teamDeparture
              ? "leave_team"
              : joined
                ? "user_added"
                : "user_removed",
            seq: ++seq,
            data: {
              user_id: "v".repeat(26),
              ...((joined || teamDeparture) && { team_id: team }),
            },
            broadcast: teamDeparture
              ? { team_id: team }
              : { channel_id: channel },
          }),
        );
        frames.push(changed);
        socket.write(changed);
        await until(
          () =>
            typingReads > baseline && (!joined || Boolean(releaseTypingStats)),
          "Membership did not refresh typing statistics",
        );
      } else if (op === "typing-release") {
        assert.deepEqual(typingActions, ["", typingRoot]);
        assert(releaseTypingStats);
        releaseTypingStats();
        releaseTypingStats = undefined;
        assert(respond, "The history completed before the membership response");
        respond();
        respond = undefined;
      } else if (op === "typing-recovered") {
        await until(
          () => typingActions.length >= 3,
          "Typing did not resume when the member count fell",
        );
        assert.deepEqual(typingActions, ["", typingRoot, typingRoot]);
      } else if (op === "typing-backlog") {
        assert(socket && respond, "The original history receipt must be held");
        typingReadsBeforeBacklog = typingReads;
        typingMembers = 3;
        holdTypingStats = true;
        const burst = Array.from({ length: 32 }, () =>
          eventTextFrame(
            JSON.stringify({
              event: "status_change",
              seq: ++seq,
              data: { user_id: "v".repeat(26), status: "online" },
              broadcast: {},
            }),
          ),
        );
        burst.push(
          eventTextFrame(
            JSON.stringify({
              event: "user_added",
              seq: ++seq,
              data: { user_id: "v".repeat(26), team_id: team },
              broadcast: { channel_id: channel },
            }),
          ),
        );
        frames.push(...burst);
        socket.write(Buffer.concat(burst));
      } else if (op === "typing-backlog-release") {
        assert.deepEqual(typingActions, ["", typingRoot, typingRoot]);
        // The Android workspace acknowledges SQLite before the held display
        // read finishes. Its reader can reach the membership event immediately.
        if (detail === "journaled")
          await until(
            () => Boolean(releaseTypingStats),
            "Journaled post blocked the membership event",
          );
        else assert.equal(typingReads, typingReadsBeforeBacklog);
        assert(respond, "History must remain held during the burst");
        respond();
        respond = undefined;
        await until(
          () => Boolean(releaseTypingStats),
          "No fresh stats after event backlog",
        );
        assert.equal(typingReads, typingReadsBeforeBacklog + 1);
        assert(releaseTypingStats);
        releaseTypingStats();
        releaseTypingStats = undefined;
      } else if (
        op === "typing-user-active" ||
        op === "typing-user-active-held" ||
        op === "typing-user-rename" ||
        op === "typing-user-inactive"
      ) {
        assert(socket);
        const deactivated = op === "typing-user-inactive";
        const rename = op === "typing-user-rename";
        const hold = op === "typing-user-active-held";
        const obsolete = deactivated && releaseTypingStats;
        if (hold) {
          assert(!releaseTypingStats);
          holdTypingStats = true;
        }
        const before = typingReads;
        if (deactivated) assert.equal(before, typingReadsAfterActivation);
        typingMembers = deactivated ? 2 : 3;
        const updated = eventTextFrame(
          JSON.stringify({
            event: "user_updated",
            seq: ++seq,
            data: {
              user: {
                id: "v".repeat(26),
                delete_at: deactivated ? 36000 : 0,
                ...(rename && { nickname: "A new label" }),
              },
            },
            broadcast: { channel_id: "", user_id: "" },
          }),
        );
        frames.push(updated);
        socket.write(updated);
        if (!rename) {
          await until(
            () =>
              typingReads > before && (!hold || Boolean(releaseTypingStats)),
            "Active member did not refresh typing stats while the older reply remained held",
          );
          assert.equal(typingReads, before + 1);
          if (obsolete) {
            assert.equal(typingConnections, 1);
            assert.equal(releaseTypingStats, obsolete);
            releaseTypingStats = undefined;
            console.log(
              "Signed audience replaced the held count on the same socket",
            );
          }
          if (!deactivated) typingReadsAfterActivation = typingReads;
        }
      } else if (op === "typing-guests-disabled") {
        assert(socket);
        assert.equal(typingConnections, 1);
        const before = typingReads;
        assert.equal(before, typingReadsAfterActivation);
        typingMembers = 2;
        deactivateGuests();
        await until(
          () => typingReads > before,
          "Bulk guest deactivation did not refresh typing stats",
        );
        assert.equal(typingReads, before + 1);
        assert.equal(typingConnections, 1);
      } else if (op === "typing-active-recovered") {
        await until(
          () => typingActions.length >= 4,
          "No typing after deactivation reduced the count",
        );
        assert.equal(typingReads, typingReadsAfterActivation + 1);
        assert.deepEqual(typingActions, [
          "",
          typingRoot,
          typingRoot,
          typingRoot,
        ]);
      } else if (op === "typing-online") {
        await until(
          () => typingConnections === 2 && typingPings === 1 && Boolean(socket),
          "Typing observer did not verify the quiet resume",
        );
        assert.deepEqual(
          typingActions,
          ["", typingRoot, typingRoot, typingRoot],
          "Offline typing was queued",
        );
      } else if (op === "typing-final") {
        await until(
          () => typingActions.length >= 5,
          "No typing from a fresh edit after reconnecting",
        );
        assert.deepEqual(typingActions, finalTypingActions);
        assert(detail, "Missing browser trace for signed audience reads");
        assertTypingResumeReads(
          typingReadsBeforeResume,
          typingReads,
          JSON.parse(detail),
        );
        console.log(
          "Signed composer typing verified",
          JSON.stringify({ typingActions, typingReads, typingConnections }),
        );
      } else if (op === "typing-disable") {
        configReadsBeforeChange = typingConfigReads;
        holdTypingConfig = true;
        typingPolicyChanged(false);
        await until(
          () => Boolean(releaseTypingConfig),
          "Configuration event did not start a signed policy refresh",
        );
        assert.equal(typingConfigReads, configReadsBeforeChange + 1);
      } else if (op === "typing-disabled-release") {
        assert(releaseTypingConfig);
        assert.deepEqual(typingActions, finalTypingActions);
        assert.equal(typingConfigReads, configReadsBeforeChange + 1);
        releaseTypingConfig();
        releaseTypingConfig = undefined;
      } else if (op === "typing-enable") {
        assert.deepEqual(typingActions, finalTypingActions);
        typingPolicyChanged(true);
      } else if (op === "typing-policy-audience-held") {
        holdTypingStats = true;
        deactivateGuests();
        await until(
          () => Boolean(releaseTypingStats),
          "The membership event did not start a signed audience refresh",
        );
      } else if (op === "typing-policy-confirmed") {
        assert.equal(typingConfigReads, configReadsBeforeChange + 2);
        assert.equal(typingConnections, 2);
        assert.deepEqual(typingActions, finalTypingActions);
        assert(releaseTypingStats);
        releaseTypingStats();
        releaseTypingStats = undefined;
      } else if (op === "typing-policy-edited") {
        await until(
          () => typingActions.length > finalTypingActions.length,
          "An edit after fresh signed enablement did not send typing",
        );
        assert.deepEqual(typingActions, [...finalTypingActions, ""]);
        console.log(
          "Signed live typing policy verified one refresh per change",
        );
      } else if (op === "typing-replay-prepare") {
        assert(socket);
        const disconnected = socket;
        socket = undefined;
        assert.deepEqual(typingActions, [...finalTypingActions, ""]);
        configReadsBeforeChange = typingConfigReads;
        const post = rows.get(typingReply);
        assert(post);
        const replayed = {
          ...post,
          message: "Reply replayed before the typing-policy update",
          update_at: post.update_at + 1,
          edit_at: post.update_at + 1,
        };
        rows.set(replayed.id, replayed);
        emit("post_edited", replayed);
        frames.push(
          eventTextFrame(
            JSON.stringify({
              event: "leave_team",
              seq: ++seq,
              data: { user_id: member, team_id: "u".repeat(26) },
              broadcast: { user_id: member },
            }),
          ),
        );
        typingPolicyChanged(false);
        typingReplay = { through: frames.length };
        disconnected.destroy();
      } else if (op === "typing-replay-held") {
        await until(
          () => Boolean(typingReplay?.pong),
          "The resumed socket did not send its signed ping during replay",
        );
        assert.equal(typingConnections, 3);
        assert.equal(typingPings, 2);
        await until(
          () => typingConfigReads === configReadsBeforeChange + 1,
          "The replayed config event did not start its signed refresh before pong",
        );
        assert.deepEqual(typingActions, [...finalTypingActions, ""]);
      } else if (op === "typing-replay-release") {
        assert(socket && typingReplay?.pong);
        assert.deepEqual(typingActions, [...finalTypingActions, ""]);
        for (const frame of frames.slice(typingReplay.through))
          socket.write(frame);
        typingReplay.pong();
        typingReplay = undefined;
      } else if (op === "typing-replay-enable") {
        assert(socket);
        assert.equal(typingConfigReads, configReadsBeforeChange + 1);
        assert.deepEqual(typingActions, [...finalTypingActions, ""]);
        typingPolicyChanged(true);
        console.log(
          "Signed replay reached the editor before pong without a typing action",
        );
      } else if (op === "typing-lost-queue") {
        assert(socket);
        assert.deepEqual(typingActions, [...finalTypingActions, ""]);
        configReadsBeforeChange = typingConfigReads;
        lostTypingQueue = queue;
        queue = "z".repeat(26);
        frames.length = 0;
        seq = 0;
        // This change never reaches the old socket or the replacement queue.
        typingEnabled = false;
        holdTypingConfig = true;
        socket.destroy();
        await until(
          () => typingConnections === 4 && typingPings === 3,
          "The lost typing queue did not return a replacement hello",
        );
        await until(
          () => Boolean(releaseTypingConfig),
          "A replacement hello did not start a signed policy refresh",
        );
        assertReplacementRefresh();
      } else if (op === "typing-lost-policy-release") {
        assert(releaseTypingConfig);
        assert.deepEqual(typingActions, [...finalTypingActions, ""]);
        releaseTypingConfig();
        releaseTypingConfig = undefined;
      } else if (op === "typing-lost-policy-confirmed") {
        assertReplacementRefresh();
        assert.deepEqual(typingActions, [...finalTypingActions, ""]);
        console.log(
          "Signed replacement queue verified one policy refresh and no typing",
        );
      } else if (op === "emoji-content") {
        assert.equal(scenario, "emoji");
        assert(
          emojiReady,
          "The signed CRT window must be ready before exposing emoji",
        );
        assert.deepEqual(emojiRequests, []);
        // The account may use the saved flat policy while opening. Publish the
        // fixture posts only after the signed CRT history and observer are ready.
        const first = row(
          one,
          "Северный отчёт :aurora_night: и :wave:. Повтор :aurora_night:.",
          "",
          { emojis: [emojiNight, unrelatedEmoji] },
        );
        const second = row(
          reply,
          "Ответ :aurora_night: и :aurora2:. Неизвестно :missing-aurora:.",
          one,
          { emojis: [emojiNight, emojiTwo] },
        );
        rows.set(first.id, first);
        rows.set(second.id, second);
        emit("posted", first);
      } else if (op === "emoji-held" || op === "emoji-release") {
        await until(
          () => Boolean(releaseEmoji),
          "Visible emoji image was never requested by ID",
        );
        if (op === "emoji-release") {
          releaseEmoji?.();
          releaseEmoji = undefined;
        }
      } else if (op === "emoji-root-rendered") {
        assert.deepEqual(emojiRequests, ["image:aurora_night"]);
      } else if (op === "emoji-first-thread-rendered") {
        await until(
          () => Boolean(releaseMissingEmoji),
          "The first visit never checked the unknown emoji name",
        );
        checkPublishedEmojiGets(1);
      } else if (op === "emoji-release-missing") {
        assert(releaseMissingEmoji, "Missing emoji response was not held");
        releaseMissingEmoji();
        releaseMissingEmoji = undefined;
      } else if (op === "reply-diagnostic") {
        assert(detail);
        console.log("Open-channel browser snapshot:", detail);
        console.log(
          "Open-channel fixture snapshot:",
          JSON.stringify({
            scenario,
            seq,
            reads,
            lastMode,
            collapsed,
            channelDenied,
            threadReads,
            socket: Boolean(socket),
            root: rows.has(one),
            reply: rows.has(reply),
          }),
        );
      } else if (op === "ready") {
        await until(
          () => Boolean(socket) && reads > 0 && lastMode === collapsed,
          "The event window did not subscribe and read the channel",
        );
        // The account first checks its saved history over REST and checks again
        // for changes on the new WebSocket queue. Measure only steady-state events.
        if (scenario === "crt" || scenario === "flat") {
          await until(
            () => otherChangeReads >= 2,
            () =>
              `The initial and fresh-queue channel sweeps did not finish (other-room deltas=${otherChangeReads}, heads=${reads}, mode=${scenario})`,
          );
        }
        initialReads = reads;
        if (scenario === "emoji") emojiReady = true;
      } else if (op === "first") {
        const post = row(one, "First event message");
        rows.set(one, post);
        awaiting = true;
        // The authentic REST history still needs refreshing for this address.
        emit("posted", post, { mentions: "malformed" });
      } else if (op === "during") {
        const until = Date.now() + 4000;
        while (!respond) {
          assert(Date.now() < until, "first event did not start HTTP");
          await new Promise((r) => setTimeout(r, 8));
        }
        const post = row(two, "Second event message");
        rows.set(two, post);
        emit("posted", post);
        respond();
        respond = undefined;
      } else if (op === "counts") {
        assert.equal(
          reads - initialReads,
          2,
          "the two groups around an in-flight HTTP read must both reach the server",
        );
      } else if (op === "paused") {
        await until(() => !socket, "The inactive window kept its WebSocket");
        if (scenario === "typing") typingReadsBeforeResume = typingReads;
      } else if (op === "offline-edit") {
        assert(!socket);
        const post = rows.get(one);
        assert(post);
        exactReads = 0;
        post.message = `First event message (${op})`;
        post.update_at++;
        post.edit_at = post.update_at;
        emit("post_edited", post);
      } else if (op === "resumed-edit") {
        await until(
          () => socketConnects.at(-1) === seq && exactReads === 1,
          () =>
            `A resumed connection did not reapply the edit by exact ID (connections ${socketConnects.join(", ")}, expected sequence ${seq}, exact reads ${exactReads})`,
        );
      } else if (op === "android-home") {
        assert(foregroundAndroid && socket);
        assert.deepEqual(socketConnects, [0]);
        const held = {
          ...row("v".repeat(26), "Held post before Android Home"),
          create_at: 300,
          update_at: 300,
        };
        rows.set(held.id, held);
        awaiting = true;
        emit("posted", held);
        const checkpoint = seq;
        await until(
          () => Boolean(respond),
          "The signed Android GET was not held",
        );
        try {
          await foregroundAndroid(false);
          await until(
            () => cancelled && !socket,
            "Android Home did not cancel its held GET and socket",
          );
          respond = undefined;
          const next = {
            ...row("u".repeat(26), "Post received after Android Home"),
            create_at: 301,
            update_at: 301,
          };
          rows.set(next.id, next);
          emit("posted", next);
        } finally {
          await foregroundAndroid(true);
        }
        await until(
          () => Boolean(socket),
          "Android did not resume its signed observer",
        );
        assert.equal(socketConnects.length, 2);
        const from = socketConnects[1];
        // The SQLite journal owns an acknowledged post even when Home cancels
        // its signed read. Older acknowledgements still require socket replay.
        assert(
          from > 0 && from <= checkpoint + 1,
          `Skipped the next post on Android resume from ${from} (held frame ${checkpoint})`,
        );
        console.log(
          `Signed Android Home cancelled the held read and resumed at sequence ${from}, after holding frame ${checkpoint}`,
        );
      } else if (op === "background-baseline") {
        assert.deepEqual(socketConnects, [0]);
        assert(threadReads.length > 0);
      } else if (op === "background-root" || op === "background-reply") {
        assert.equal(scenario, "background");
        assert(socket, "The minimized workspace retired its signed observer");
        assert.deepEqual(socketConnects, [0]);
        const isRoot = op === "background-root";
        const message = isRoot
          ? "Mention received while minimized"
          : "Reply received while minimized";
        if (isRoot) {
          assert.equal(rows.size, 0, "The minimized channel must be empty");
          for (let index = 1; index <= 18; index++) {
            const id = `h${String(index).padStart(25, "0")}`;
            const text = `Saved reply ${index}. ${"Read while in focus. ".repeat(12)}`;
            rows.set(id, {
              ...row(id, text, one),
              create_at: 100 + index,
              update_at: 100 + index,
            });
          }
        }
        const post = {
          ...row(
            isRoot ? one : reply,
            `${message}. ${"Background message. ".repeat(135)}`,
            isRoot ? "" : one,
          ),
          create_at: isRoot ? 100 : 202,
          update_at: isRoot ? 100 : 202,
        };
        rows.set(post.id, post);
        emit(
          "posted",
          post,
          isRoot ? { mentions: JSON.stringify([member]) } : {},
        );
      } else if (op === "background-root-edited") {
        assert(socket);
        assert.deepEqual(socketConnects, [0]);
        const root = rows.get(one);
        assert(root);
        root.message = root.message.replace(
          "while minimized.",
          "while minimized and updated.",
        );
        root.update_at++;
        root.edit_at = root.update_at;
        emit("post_edited", root);
      } else if (op === "background-hidden-applied") {
        assert(socket);
        assert.deepEqual(socketConnects, [0]);
        assert(reads > initialReads && threadReads.some(({ reply }) => reply));
        console.log(
          "Signed hidden root and thread visible in their views before restore",
        );
      } else if (op === "background-checkpoint") {
        await until(
          () => !socket,
          "An offline minimized workspace retained its socket",
        );
        const post = rows.get(one);
        assert(post);
        post.message = post.message.replace(
          "Mention received while minimized",
          "Offline edit received after restoring network",
        );
        post.update_at++;
        post.edit_at = post.update_at;
        emit("post_edited", post);
      } else if (op === "history") {
        assert.equal(rows.size, 0);
        for (let n = 1; n <= 32; n++) {
          const id = `h${n.toString(36).padStart(25, "0")}`;
          const post = row(
            id,
            `History passage ${n}. ${"Older message. ".repeat(24)}`,
          );
          post.create_at = 100 + n;
          post.update_at = post.create_at;
          rows.set(id, post);
          if (n === 32) emit("posted", post);
        }
      } else if (op === "history-edit") {
        const post = rows.get(`h${(15).toString(36).padStart(25, "0")}`);
        assert(post);
        post.message = `Expanded older passage. ${"Remote edit. ".repeat(115)}`;
        post.update_at++;
        post.edit_at = post.update_at;
        emit("post_edited", post);
      } else if (op === "unread-own" || op === "unread-seed-own") {
        const post = {
          ...row("w".repeat(26), "Own published message"),
          user_id: member,
          create_at: 180,
          update_at: 180,
        };
        rows.set(post.id, post);
        if (op === "unread-own") {
          holdUnreadOwn = true;
          refuseUnreadHead = Boolean(foregroundAndroid);
          emit("posted", post);
          await until(
            () => Boolean(releaseUnreadOwn),
            "Own latest request did not reach the server",
          );
        }
      } else if (op === "unread-replay") {
        const existing = rows.get(`h${(32).toString(36).padStart(25, "0")}`);
        assert(existing);
        emit("posted", existing);
      } else if (
        op === "unread-batch" ||
        op === "unread-deep" ||
        op === "unread-gap"
      ) {
        const group =
          op === "unread-batch"
            ? { prefix: "n", text: "New", at: 200 }
            : op === "unread-deep"
              ? { prefix: "v", text: "Deep", at: 300 }
              : { prefix: "g", text: "Across gap", at: 400 };
        separateLatest = op === "unread-gap";
        for (let n = 1; n <= 3; n++) {
          const post = row(
            `${group.prefix}${String(n).padStart(25, "0")}`,
            `${group.text} published message ${n}`,
          );
          post.create_at = op === "unread-batch" && n < 3 ? 180 : group.at + n;
          post.update_at = post.create_at;
          rows.set(post.id, post);
          if (op !== "unread-batch") emit("posted", post);
        }
        if (op === "unread-batch") {
          assert(
            releaseUnreadOwn,
            "The earlier own history request was not held",
          );
          releaseUnreadOwn();
          releaseUnreadOwn = undefined;
        }
      } else if (op === "unread-first-address") {
        const post = rows.get(`n${"1".padStart(25, "0")}`);
        assert(post);
        emit("posted", post);
      } else if (op === "unread-followup-addresses") {
        // The first address has now been observed, and its latest read returned all three rows.
        for (const n of [2, 3]) {
          const post = rows.get(`n${String(n).padStart(25, "0")}`);
          assert(post);
          emit("posted", post);
        }
      } else if (op === "unread-delete-first") {
        const id = `n${String(1).padStart(25, "0")}`;
        const post = rows.get(id);
        assert(post);
        removedAt.set(id, post.create_at);
        rows.delete(id);
        emit("post_deleted", post);
      } else if (op === "navigate-begin") {
        const post = {
          ...row("x".repeat(26), "There is a delayed post in Live room"),
          create_at: 133,
          update_at: 133,
        };
        rows.set(post.id, post);
        awaiting = true;
        emit("posted", post);
        await until(
          () => Boolean(respond),
          "The original channel read never started",
        );
      } else if (op === "navigate-release") {
        assert(
          respond && !cancelled,
          "Leaving the view cancelled the joined channel’s background read",
        );
        respond();
        respond = undefined;
      } else if (op === "reply") {
        const post = row(reply, "Live event reply", one);
        rows.set(reply, post);
        emit("posted", post);
      } else if (op === "edit") {
        const post = rows.get(reply);
        assert(post);
        post.message = "Edited event reply";
        post.update_at++;
        emit("post_edited", post);
      } else if (op === "delete-root") {
        const post = rows.get(one);
        assert(post && !pendingRootDeletion);
        // A new channel or thread page must already omit the deleted bodies.
        // Release a concurrent exact refusal only after the editor has seen
        // the signed deletion, so the two transitions are tested in order.
        pendingRootDeletion = new Promise((resolve) => {
          releaseRootRefusal = resolve;
        });
        remove(post);
        for (const child of rows.values()) {
          if (child.root_id === one) remove(child);
        }
        emit("post_deleted", post);
      } else if (op === "root-deletion-observed") {
        assert(pendingRootDeletion);
        releaseRootRefusal?.();
        releaseRootRefusal = undefined;
        pendingRootDeletion = undefined;
      } else if (op === "delete-reply" || op === "delete-second") {
        const id = op === "delete-reply" ? reply : two;
        const post = rows.get(id);
        assert(post);
        remove(post);
        emit("post_deleted", post);
      } else if (op === "revoke") {
        channelDenied = true;
        emit("posted", row(refusalPost, "Now outside the old membership"));
        console.log("Channel refusal event", {
          seq,
          connected: Boolean(socket?.writable),
          connections: socketConnects.length,
        });
      } else if (op === "complete") {
        assert.equal(pendingRootDeletion, undefined);
        assert.equal(
          submitAttempts,
          0,
          "A deleted reply draft reached POST /posts",
        );
        if (scenario === "typing")
          assert.deepEqual(typingActions, [...finalTypingActions, ""]);
        if (scenario === "emoji") {
          checkPublishedEmojiGets(2);
          console.log(
            "Signed published inline emoji HTTP",
            JSON.stringify(emojiRequests),
          );
        }
        if (scenario === "background") {
          assert(socket);
          assert.deepEqual(socketConnects, [0, 4]);
          assert.equal(resumed, 1);
          assert.equal(backgroundEditReads, 1);
          console.log("Signed background checkpoint resumed at sequence 4");
        }
        completed.push(scenario);
        console.log("Open channel event fixture verified", completed.at(-1));
      } else if (op === "end") {
        if (completed.includes(scenario))
          await until(() => !socket, "Closing the App left its observer open");
        active = false;
        socket?.end();
        socket = undefined;
      } else throw Error(`Unknown event window step ${op}`);
      return true;
    },
    verify(desktop: boolean) {
      assert.deepEqual(completed, [
        "crt",
        "unread",
        "flat",
        "emoji",
        "typing",
        ...(desktop ? ["background"] : []),
      ]);
    },
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      const installation = [
        base,
        ...Object.values(isolatedBases),
        backgroundBase,
      ].find((prefix) => url.pathname.startsWith(prefix));
      if (!installation) return false;
      const path = url.pathname.slice(installation.length);
      if (!active || installation !== installationBase) {
        // A saved account can still be queried between window scenarios.
        if (
          ![
            "config/client",
            "license/client",
            "users/me/teams",
            "users/me/teams/members",
            "users/me/preferences",
          ].includes(path)
        )
          return false;
        assert.equal(req.method, "GET");
        assert.equal(
          req.headers.authorization,
          "Bearer fixture-second-session",
        );
        assert.equal(req.headers.cookie, undefined);
        res
          .writeHead(503, { "content-type": "application/json" })
          .end(JSON.stringify({ status_code: 503 }));
        return true;
      }
      assert.equal(req.headers.authorization, "Bearer fixture-second-session");
      assert.equal(req.headers.cookie, undefined);
      if (
        channelDenied &&
        (path === `posts/${refusalPost}` ||
          path === `channels/${channel}/posts`)
      ) {
        const scope = path.startsWith("posts/") ? "post" : "history";
        console.log("Channel refusal request", scope);
        res.once("close", () => {
          console.log(
            "Channel refusal response",
            scope,
            res.writableFinished ? res.statusCode : "interrupted",
          );
        });
      }
      if (path === "posts" && req.method === "POST") submitAttempts++;
      function send(result: unknown) {
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify(result));
        return true;
      }
      if (path === "channels/members/me/view")
        return send(await channelViewReceipt(req, url));
      const viewed = [channel, otherChannel].find(
        (id) => path === `channels/${id}/members/${member}`,
      );
      if (viewed) {
        assert.equal(req.method, "GET");
        return send({
          channel_id: viewed,
          user_id: member,
          last_viewed_at: 100,
          msg_count: 0,
          msg_count_root: 0,
          mention_count: 0,
          mention_count_root: 0,
          urgent_mention_count: 0,
        });
      }
      if (scenario === "emoji" && path.startsWith("emoji/")) {
        assert.equal(req.method, "GET");
        if (path.startsWith("emoji/name/")) {
          const name = path.slice("emoji/name/".length);
          const request = `name:${name}`;
          const hold =
            name === "missing-aurora" && !emojiRequests.includes(request);
          emojiRequests.push(request);
          const identity = [emojiNight, emojiTwo, unrelatedEmoji].find(
            (entry) => entry.name === name,
          );
          if (identity) return send(identity);
          const missing = () =>
            res.writeHead(404, { "content-type": "application/json" }).end(
              JSON.stringify({
                id: "app.emoji.get_by_name.no_result",
                status_code: 404,
              }),
            );
          if (hold) releaseMissingEmoji = missing;
          else missing();
          return true;
        }
        const identity = [emojiNight, emojiTwo, unrelatedEmoji].find(
          (entry) => path === `emoji/${entry.id}/image`,
        );
        assert(identity, `Unexpected image request ${path}`);
        emojiRequests.push(`image:${identity.name}`);
        const image = Buffer.from(emojiCatalogPng.prefix, "base64");
        res.writeHead(200, {
          "content-type": "image/png",
          "content-length": image.length,
        });
        if (
          identity === emojiNight &&
          emojiRequests.filter((item) => item === "image:aurora_night")
            .length === 1
        ) {
          res.write(image.subarray(0, 8));
          releaseEmoji = () => res.end(image.subarray(8));
        } else res.end(image);
        return true;
      }
      if (path === `teams/${team}/commands/autocomplete`) {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "");
        return send([]);
      }
      const teamRoute = `users/me/teams/${team}`;
      if (
        path === `${teamRoute}/threads` &&
        url.searchParams.get("threadsOnly") === "true"
      ) {
        assert.equal(req.method, "GET");
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          per_page: "25",
          extended: "true",
          threadsOnly: "true",
          unread: "false",
        });
        return send({ total: 0, threads: [] });
      }
      if (path === "users/me/teams")
        return send([
          { id: team, name: "polar", display_name: "Polar", delete_at: 0 },
        ]);
      if (path === "users/me/teams/members")
        return send([
          { team_id: team, user_id: member, roles: "team_user", delete_at: 0 },
        ]);
      if (path === "users/me/preferences") return send([]);
      if (path === `${teamRoute}/channels`)
        return send(
          [
            [
              channel,
              "town-square",
              scenario === "typing" ? "Typing room" : "Live room",
            ],
            [otherChannel, "other-room", "Other room"],
          ].map(([id, name, display_name]) => ({
            id,
            team_id: team,
            name,
            display_name,
            type: "O",
            delete_at: 0,
          })),
        );
      if (path === `${teamRoute}/channels/members`)
        return send(
          [channel, otherChannel].map((channel_id) => ({
            channel_id,
            user_id: member,
            roles: "channel_user",
          })),
        );
      if (path === `${teamRoute}/channels/categories`)
        return send({
          order: ["k".repeat(26)],
          categories: [
            {
              id: "k".repeat(26),
              team_id: team,
              user_id: member,
              type: "channels",
              display_name: "Channels",
              channel_ids: [channel, otherChannel],
              sorting: "manual",
              sort_order: 0,
              collapsed: false,
              muted: false,
            },
          ],
        });
      if (path === "config/client") {
        assert.equal(req.method, "GET");
        if (scenario === "typing") {
          typingConfigReads++;
          console.log(
            `Signed typing GET config/client #${typingConfigReads} during ${typingStep} (connection ${typingConnections}, response ${holdTypingConfig ? "held" : "immediate"}).`,
          );
        }
        const config = {
          CollapsedThreads: collapsed ? "always_on" : "disabled",
          TeammateNameDisplay:
            scenario === "typing" && !typingEnabled ? "full_name" : "username",
          EnableUserStatuses: "false",
          WebsocketURL: "",
          WebsocketSecurePort: "443",
          ...(scenario === "typing" && {
            EnableUserTypingMessages: String(typingEnabled),
            TimeBetweenUserTypingUpdatesMilliseconds: "3000",
            MaxNotificationsPerChannel: "3",
          }),
        };
        if (scenario === "typing" && holdTypingConfig) {
          holdTypingConfig = false;
          releaseTypingConfig = () => send(config);
          return true;
        }
        return send(config);
      }
      const replayRoom = "replayroom".padEnd(26, "0");
      if (scenario === "typing" && path === `channels/${replayRoom}/stats`) {
        return send({ channel_id: replayRoom, member_count: 2 });
      }
      if (scenario === "typing" && path === `channels/${channel}/stats`) {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "?exclude_files_count=true");
        typingReads++;
        console.log(
          `Signed typing GET channels/:id/stats #${typingReads} during ${typingStep} (connection ${typingConnections}).`,
        );
        const snapshot = { channel_id: channel, member_count: typingMembers };
        if (holdTypingStats) {
          holdTypingStats = false;
          releaseTypingStats = () => {
            send(snapshot);
          };
          return true;
        }
        return send(snapshot);
      }
      if (path === "license/client") return send({ IsLicensed: "false" });
      if (path === "users/me" || path === `users/${member}`)
        return send({ id: member, username: "reader", roles: "system_user" });
      if (path === "users/ids") {
        const ids = await readJson(req);
        assert(Array.isArray(ids));
        return send(
          ids.map((id) => ({
            id,
            username: id === member ? "reader" : "peer",
          })),
        );
      }
      if (path === "roles/names") {
        const names = await readJson(req);
        assert(Array.isArray(names));
        return send(
          names.map((name) => ({ name, permissions: ["create_post"] })),
        );
      }
      if (path === `channels/${otherChannel}/posts`) {
        if (url.searchParams.has("since")) {
          otherChangeReads++;
          for (const sendHello of heldHellos) sendHello();
          heldHellos.clear();
        }
        const post = {
          ...row("y".repeat(26), "Independent channel position"),
          channel_id: otherChannel,
        };
        return send({
          ...list([]),
          order: [post.id],
          posts: { [post.id]: post },
        });
      }
      if (path === `channels/${channel}/posts`) {
        if (channelDenied) {
          console.log("Signed channel history refusal", url.search);
          res.writeHead(403, { "content-type": "application/json" }).end(
            JSON.stringify({
              status_code: 403,
              id: "fixture.channel.forbidden",
            }),
          );
          return true;
        }
        const q = url.searchParams;
        const requestedMode = q.get("collapsedThreads") === "true";
        let ids = [...rows.values()]
          .filter((post) => !requestedMode || !post.root_id)
          .reverse()
          .map((post) => post.id);
        const after = q.get("after"),
          before = q.get("before");
        const cursor = after ?? before;
        if (cursor) {
          const at = rows.get(cursor)?.create_at ?? removedAt.get(cursor);
          ids = ids.filter((id) => {
            const post = rows.get(id);
            assert(post);
            return (
              at !== undefined &&
              (after ? post.create_at > at : post.create_at < at)
            );
          });
        } else if (!q.has("since")) {
          reads++;
          lastMode = requestedMode;
          if (holdUnreadOwn) {
            if (refuseUnreadHead) {
              refuseUnreadHead = false;
              res
                .writeHead(503, { "content-type": "application/json" })
                .end(JSON.stringify({ status_code: 503 }));
              console.log(
                "Signed Android event head returned 503 before its durable retry",
              );
              return true;
            }
            holdUnreadOwn = false;
            releaseUnreadOwn = () => {
              const observed = [...rows.values()]
                .filter((post) => !requestedMode || !post.root_id)
                .reverse()
                .map(({ id }) => id);
              send(list(observed));
            };
            return true;
          }
          if (separateLatest) ids = ids.filter((id) => id.startsWith("g"));
          if (awaiting) {
            awaiting = false;
            const captured = list(ids);
            res.on("close", () => {
              if (!res.writableEnded) cancelled = true;
            });
            respond = () => {
              send(captured);
            };
            return true;
          }
        }
        const page = list(ids);
        if (separateLatest && !cursor && !q.has("since"))
          page.prev_post_id = "m".repeat(26);
        return send(page);
      }
      if (
        pendingRootDeletion &&
        (path === `posts/${one}` || path === `posts/${one}/thread`)
      ) {
        await pendingRootDeletion;
      }
      const threadRoot = scenario === "typing" ? typingRoot : one;
      if (path === `posts/${threadRoot}/thread`) {
        threadReads.push({
          query: url.search,
          root: rows.has(threadRoot),
          reply: rows.has(scenario === "typing" ? typingReply : reply),
        });
      }
      if (path === `posts/${threadRoot}/thread` && rows.has(threadRoot)) {
        const fromPost = url.searchParams.get("fromPost");
        let replies = [...rows.values()].filter(
          (post) => post.root_id === threadRoot && post.id !== fromPost,
        );
        if (scenario === "background") {
          const direction = url.searchParams.get("direction");
          assert(direction === "up" || direction === "down");
          const sign = direction === "up" ? -1 : 1;
          const from = Number(url.searchParams.get("fromCreateAt"));
          const compare = (
            first: { create_at: number; id?: string },
            second: typeof first,
          ) =>
            sign *
            (first.create_at - second.create_at ||
              (first.id && second.id ? first.id.localeCompare(second.id) : 0));
          if (from)
            replies = replies.filter(
              (post) =>
                compare(post, { create_at: from, id: fromPost ?? undefined }) >
                0,
            );
          replies.sort(compare);
          const count = Number(url.searchParams.get("perPage"));
          assert(count > 0);
          return send({
            ...list([
              threadRoot,
              ...replies.slice(0, count).map(({ id }) => id),
            ]),
            has_next: replies.length > count,
          });
        }
        return send({
          ...list([threadRoot, ...replies.map(({ id }) => id)]),
          has_next: false,
        });
      }
      const post = rows.get(path.slice("posts/".length));
      if (path.startsWith("posts/") && post) {
        if (post.id === one) exactReads++;
        if (
          scenario === "background" &&
          post.id === one &&
          post.message.startsWith("Offline edit received")
        )
          backgroundEditReads++;
        return send(post);
      }
      res.writeHead(404, { "content-type": "application/json" }).end(
        JSON.stringify({
          id: "fixture.unknown",
          message: path,
          status_code: 404,
        }),
      );
      return true;
    },
  };
}
