import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";
import { openAccountRestConnection } from "./native-rest.ts";
import { readSchedulingCalendar } from "./scheduling-calendar.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const origin = "https://chat.example.test";
const userId = "u".repeat(26);
const otherId = "v".repeat(26);
const postId = "p".repeat(26);
const targetTime = 1_817_000_123;
const reminder = { postId, targetTime };
const ok = '{"status":"OK"}';
const replyHead = (status: number, hasBody = true) => ({
  status,
  hasBody,
  headers: hasBody ? [["content-type", "application/json"]] : [],
});
const written = () =>
  ipc.mock.calls
    .filter(([command]) => command === "send_rest_request")
    .map(([, args]) => args);

beforeEach(() => {
  ipc.mockReset();
});

function bodyBytes(body: string) {
  const encoded = new TextEncoder().encode(body);
  const bytes = new ArrayBuffer(encoded.length);
  new Uint8Array(bytes).set(encoded);
  return bytes;
}

function reply(status: number, body: string | null) {
  let bytes = bodyBytes(body ?? "");
  ipc.mockImplementation(async (command) => {
    switch (command) {
      case "open_rest_connection":
        return 17;
      case "prepare_rest_request":
        return 21;
      case "send_rest_request":
        return replyHead(status, body !== null);
      case "read_rest_body": {
        const chunk = bytes;
        bytes = new ArrayBuffer(0);
        return chunk;
      }
      case "cancel_rest_request":
      case "close_rest_connection":
        return;
      default:
        throw Error(`Unexpected IPC command ${command}`);
    }
  });
}

test.each(["", "/team/chat"])(
  "uses the signed connection's installation %s and own user with exact Unix seconds",
  async (prefix) => {
    reply(200, ok);
    const account = await openAccountRestConnection(origin + prefix, userId);
    try {
      await expect(
        account.setOwnPostReminder(reminder),
      ).resolves.toBeUndefined();
      expect(ipc).toHaveBeenCalledWith("open_rest_connection", {
        basePath: origin + prefix,
        userId,
      });
      expect(written()).toEqual([
        {
          connection: 17,
          exchange: 21,
          method: "POST",
          url: `${origin}${prefix}/api/v4/users/${userId}/posts/${postId}/reminder`,
          headers: [["content-type", "application/json"]],
          body: `{"target_time":${targetTime}}`,
        },
      ]);
      expect(ipc).not.toHaveBeenCalledWith(
        "cancel_rest_request",
        expect.anything(),
      );
    } finally {
      await account.close();
    }
  },
);

test("sends a root and a reply reminder with seconds from the signed account's calendar", async () => {
  const prefix = "/team/chat";
  const replyId = "r".repeat(26);
  const responses = [
    JSON.stringify({
      id: userId,
      timezone: {
        useAutomaticTimezone: "false",
        automaticTimezone: "",
        manualTimezone: "America/New_York",
      },
    }),
    ok,
    ok,
  ];
  let exchange = 20;
  let bytes = new ArrayBuffer(0);
  ipc.mockImplementation(async (command) => {
    switch (command) {
      case "open_rest_connection":
        return 17;
      case "prepare_rest_request":
        return ++exchange;
      case "send_rest_request": {
        const response = responses.shift();
        if (!response) throw Error("Unexpected reminder request");
        bytes = bodyBytes(response);
        return replyHead(200);
      }
      case "read_rest_body": {
        const chunk = bytes;
        bytes = new ArrayBuffer(0);
        return chunk;
      }
      case "cancel_rest_request":
      case "close_rest_connection":
        return;
      default:
        throw Error(`Unexpected IPC command ${command}`);
    }
  });
  const account = await openAccountRestConnection(origin + prefix, userId);
  try {
    const calendar = await readSchedulingCalendar(account);
    expect(calendar.timeZone).toBe("America/New_York");
    const now = Date.parse("2026-11-01T05:40:00.500Z");
    const rootTime = calendar.reminderAfter(30, now);
    const next = calendar.initialReminderTime(now);
    if (rootTime === null || !next) throw Error("Expected a future reminder");
    const replyTime = calendar.resolveReminder(
      next.value,
      now,
      next.targetTime,
    );
    if (replyTime.kind !== "ready")
      throw Error("Expected the second occurrence");
    expect(written()).toHaveLength(1);
    await account.setOwnPostReminder({ postId, targetTime: rootTime });
    await account.setOwnPostReminder({
      postId: replyId,
      targetTime: replyTime.instant.targetTime,
    });

    const api = `${origin}${prefix}/api/v4/users`;
    expect(written()).toMatchObject([
      { connection: 17, method: "GET", url: `${api}/me` },
      {
        connection: 17,
        method: "POST",
        url: `${api}/${userId}/posts/${postId}/reminder`,
        body: JSON.stringify({
          target_time: Date.parse("2026-11-01T06:10:01Z") / 1000,
        }),
      },
      {
        connection: 17,
        method: "POST",
        url: `${api}/${userId}/posts/${replyId}/reminder`,
        body: JSON.stringify({
          target_time: Date.parse("2026-11-01T06:00:00Z") / 1000,
        }),
      },
    ]);
  } finally {
    await account.close();
  }
});

test("validates the target before dispatch and keeps the caller's abort reason", async () => {
  reply(200, ok);
  const account = await openAccountRestConnection(origin, userId);
  try {
    for (const target of [
      { ...reminder, postId: "invalid/post" },
      { ...reminder, targetTime: -1 },
      { ...reminder, targetTime: 0 },
      { ...reminder, targetTime: 1.25 },
      { ...reminder, targetTime: Number.NaN },
      { ...reminder, targetTime: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      await expect(account.setOwnPostReminder(target)).rejects.toBeInstanceOf(
        TypeError,
      );
    }
    const reason = Error("reminder invocation cancelled");
    await expect(
      account.setOwnPostReminder(reminder, AbortSignal.abort(reason)),
    ).rejects.toBe(reason);
    expect(written()).toEqual([]);
    expect(ipc).not.toHaveBeenCalledWith(
      "prepare_rest_request",
      expect.anything(),
    );
  } finally {
    await account.close();
  }
});

test.each([
  [201, ok],
  [204, null],
  [200, null],
  [200, "null"],
  [200, '{"status":"pending"}'],
  [200, '{"status":'],
] as const)(
  "does not confirm or repeat a POST with HTTP %s and body %s",
  async (status, body) => {
    reply(status, body);
    const account = await openAccountRestConnection(origin, userId);
    try {
      await expect(account.setOwnPostReminder(reminder)).rejects.toBeInstanceOf(
        Error,
      );
      expect(written()).toHaveLength(1);
      if (status === 201)
        expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
          connection: 17,
          exchange: 21,
        });
    } finally {
      await account.close();
    }
  },
);

test.each([403, 500])(
  "preserves HTTP %s with no second write",
  async (status) => {
    const refusal = { id: "fixture.response", status_code: status };
    reply(status, JSON.stringify(refusal));
    const account = await openAccountRestConnection(origin, userId);
    try {
      const error: unknown = await account
        .setOwnPostReminder(reminder)
        .catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(ResponseError);
      if (!(error instanceof ResponseError)) throw error;
      expect(error.response.status).toBe(status);
      await expect(error.response.json()).resolves.toEqual(refusal);
      expect(written()).toHaveLength(1);
    } finally {
      await account.close();
    }
  },
);

test("a lost response stays unconfirmed after exactly one signed send", async () => {
  let send = 0;
  ipc.mockImplementation(async (command) => {
    switch (command) {
      case "open_rest_connection":
        return 17;
      case "prepare_rest_request":
        return 21;
      case "send_rest_request":
        send++;
        throw "network";
      case "close_rest_connection":
        return;
      default:
        throw Error(`Unexpected IPC command ${command}`);
    }
  });
  const account = await openAccountRestConnection(origin, userId);
  try {
    const failure: unknown = await account
      .setOwnPostReminder(reminder)
      .catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(FetchError);
    expect(failure).toHaveProperty("cause.cause", "network");
    expect(send).toBe(1);
  } finally {
    await account.close();
  }
});

test.each(["caller", "account"] as const)(
  "a delayed HTTP 200 body cannot confirm the reminder after the %s leaves",
  async (leaving) => {
    let markBodyRead!: () => void;
    const bodyStarted = new Promise<void>((resolve) => {
      markBodyRead = resolve;
    });
    let deliverBody!: (bytes: ArrayBuffer) => void;
    const body = new Promise<ArrayBuffer>((resolve) => {
      deliverBody = resolve;
    });
    ipc.mockImplementation(async (command, args) => {
      switch (command) {
        case "open_rest_connection":
          return (args as { userId: string }).userId === userId ? 17 : 18;
        case "prepare_rest_request":
          return 21;
        case "send_rest_request":
          return replyHead(200);
        case "read_rest_body":
          markBodyRead();
          return body;
        case "cancel_rest_request":
        case "close_rest_connection":
          return;
        default:
          throw Error(`Unexpected IPC command ${command}`);
      }
    });
    const account = await openAccountRestConnection(origin, userId);
    const caller = new AbortController();
    const reason = Error("caller left");
    const pending = account
      .setOwnPostReminder(reminder, caller.signal)
      .catch((cause: unknown) => cause);
    await bodyStarted;
    if (leaving === "account") await account.close();
    else caller.abort(reason);
    const replacement = await openAccountRestConnection(origin, otherId);
    try {
      deliverBody(bodyBytes(ok));
      expect(await pending).toBe(leaving === "account" ? "cancelled" : reason);
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: 17,
        exchange: 21,
      });
      expect(written()).toHaveLength(1);
    } finally {
      await Promise.all([account.close(), replacement.close()]);
    }
  },
);
