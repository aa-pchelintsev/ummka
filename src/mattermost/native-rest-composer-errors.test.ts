import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installAbortSignalMethods } from "../device/abort-signal.ts";
import { mutationFailure } from "./mutation-error.ts";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const any = Object.getOwnPropertyDescriptor(AbortSignal, "any");
const exchange = { connection: 9, exchange: 27 };

beforeEach(() => {
  Reflect.deleteProperty(AbortSignal, "any");
  installAbortSignalMethods();
  ipc.mockReset();
});
afterEach(() => {
  if (any) Object.defineProperty(AbortSignal, "any", any);
  else Reflect.deleteProperty(AbortSignal, "any");
});

function failedRequest(
  status: number,
  body: () => Promise<ArrayBuffer>,
  list?: { release: Promise<void>; preferences: boolean },
) {
  let next = exchange.exchange;
  let sentPreferences = false;
  ipc.mockImplementation(async (command, args) => {
    const preflight =
      list?.preferences &&
      (args as { exchange?: number })?.exchange === exchange.exchange;
    switch (command) {
      case "open_rest_connection":
        return exchange.connection;
      case "prepare_rest_request":
        return next++;
      case "send_rest_request":
        return { status: preflight ? 200 : status, headers: [], hasBody: true };
      case "read_rest_body":
        if (preflight) {
          if (sentPreferences) return new ArrayBuffer(0);
          sentPreferences = true;
          return Response.json([]).arrayBuffer();
        }
        return body();
      case "begin_composer_preference_write":
      case "begin_server_draft_load":
      case "begin_schedule_load":
        return 12;
      case "cancel_schedule_load":
      case "cancel_server_draft_load":
        return list?.release;
      case "end_composer_preference_write":
      case "cancel_rest_request":
      case "close_rest_connection":
        return;
      default:
        throw Error(command);
    }
  });
  return openAccountRestConnection(
    "https://chat.example.test/team",
    "a".repeat(26),
  );
}

test.each([
  ["schedule", "/posts/scheduled/team/"],
  ["server_draft", "/users/me/preferences"],
  ["server_draft", "/drafts"],
])(
  "closing a %s list during ticket cleanup releases the failed %s exchange",
  async (list, path) => {
    let finish!: () => void;
    const release = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const body = vi.fn();
    const preferences = path === "/drafts";
    const account = await failedRequest(500, body, { release, preferences });
    const caller = new AbortController();
    const teamId = "t".repeat(26);
    const pending =
      list === "schedule"
        ? account.refreshStoredScheduledPosts(teamId, false, caller.signal)
        : account.refreshStoredSyncedDrafts(teamId, caller.signal, {
            installation: true,
            published: vi.fn(),
          });
    try {
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith(`cancel_${list}_load`, {
          rid: 9,
          load: 12,
        }),
      );
      const failed = { connection: 9, exchange: preferences ? 28 : 27 };
      if (preferences) {
        expect(ipc).toHaveBeenCalledWith(
          "send_rest_request",
          expect.objectContaining({
            ...exchange,
            method: "GET",
            url: expect.stringContaining("/users/me/preferences"),
          }),
        );
      }
      expect(ipc).toHaveBeenCalledWith(
        "send_rest_request",
        expect.objectContaining({
          ...failed,
          method: "GET",
          url: expect.stringContaining(path),
        }),
      );
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", failed);
      caller.abort("closed");
      finish();
      await expect(pending).rejects.toBe("closed");
      expect(body).not.toHaveBeenCalled();
    } finally {
      finish();
      await account.close();
    }
  },
);

test.each(["formatting", "tone"])(
  "closing the %s owner cancels an in-flight refusal body",
  async (kind) => {
    let finish!: (data: ArrayBuffer) => void;
    const body = new Promise<ArrayBuffer>((resolve) => {
      finish = resolve;
    });
    const account = await failedRequest(403, () => body);
    const caller = new AbortController();
    const write =
      kind === "formatting"
        ? account.updateFormattingBarPreference("comment", true, caller.signal)
        : account.updateEmojiTonePreference("1F3FD", caller.signal);
    const pending = write
      .catch(mutationFailure)
      .catch((error: unknown) => error);
    try {
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith("read_rest_body", exchange),
      );
      caller.abort("closed");
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith("cancel_rest_request", exchange),
      );
      expect(await pending).toBe("closed");
      expect(ipc).toHaveBeenCalledWith("end_composer_preference_write", {
        rid: 9,
        reservation: 12,
      });
    } finally {
      finish(new ArrayBuffer(0));
      await pending;
      await account.close();
    }
  },
);

test("a completed formatting refusal retains its signed status and message", async () => {
  const results = [
    await Response.json({
      status_code: 403,
      id: "no_permission",
      message: "Denied",
    }).arrayBuffer(),
    new ArrayBuffer(0),
  ];
  const account = await failedRequest(
    403,
    async () => results.shift() ?? new ArrayBuffer(0),
  );
  const caller = new AbortController();
  try {
    await expect(
      account
        .updateFormattingBarPreference("comment", true, caller.signal)
        .catch(mutationFailure),
    ).resolves.toEqual({
      kind: "refused",
      refusal: { status: 403, code: "no_permission", message: "Denied" },
    });
  } finally {
    await account.close();
  }
});

test.each(["follow-up GET", "recovery PUT"])(
  "a failed %s cannot leak its exchange or change the accepted result",
  async (failure) => {
    const choice = {
      scheduledAt: 1_940_000_000_000,
      updatedAt: 1_780_000_000_001,
    };
    const recover = failure === "recovery PUT";
    const chunks = [
      await Response.json(recover ? [] : { status: "OK" }).arrayBuffer(),
      new ArrayBuffer(0),
    ];
    let request = 0;
    ipc.mockImplementation(async (command, args) => {
      switch (command) {
        case "open_rest_connection":
          return 9;
        case "prepare_rest_request":
          return ++request;
        case "send_rest_request":
          return {
            status: request === 1 ? 200 : 500,
            headers: [],
            hasBody: true,
          };
        case "read_rest_body":
          return chunks.shift();
        case "begin_composer_preference_write":
          return {
            reservation: 31,
            choice,
            action: recover ? "readBeforeWrite" : "write",
          };
        case "begin_composer_preferences_read":
          return 12;
        case "store_composer_preferences_read":
          return (args as { preferences: unknown }).preferences;
        case "store_composer_preference":
          return recover;
        case "cancel_composer_preferences_read":
        case "end_composer_preference_write":
        case "cancel_rest_request":
        case "close_rest_connection":
          return;
        default:
          throw Error(command);
      }
    });
    const account = await openAccountRestConnection(
      "https://chat.example.test/team",
      "a".repeat(26),
    );
    const caller = new AbortController();
    try {
      if (recover)
        await expect(
          account.refreshComposerPreferences(caller.signal),
        ).resolves.toMatchObject({ recentSchedule: null });
      else
        await expect(
          account.rememberRecentManualSchedule(choice, caller.signal),
        ).resolves.toBe("confirmed");
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith("end_composer_preference_write", {
          rid: 9,
          reservation: 31,
        }),
      );
      expect(request).toBe(2);
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: 9,
        exchange: 2,
      });
      expect(caller.signal.aborted).toBe(false);
    } finally {
      await account.close();
    }
  },
);
