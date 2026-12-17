import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { storedSyncedDrafts } from "./stored-synced-drafts.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const native = vi.mocked(invoke);
const teamId = "a".repeat(26);
const whileOpen = <T>(
  run: (signal: AbortSignal) => Promise<T>,
  signal = new AbortController().signal,
) => run(signal);

beforeEach(() => native.mockReset());

test("readback uses the SQLite route for the team or single address", async () => {
  const remote = vi.fn();
  const account = storedSyncedDrafts(7, remote, whileOpen);
  const address = { channelId: "c".repeat(26), rootId: "r".repeat(26) };
  native.mockResolvedValue({ kind: "unloaded" });
  await expect(
    account.readStoredSyncedDrafts(teamId, address),
  ).resolves.toEqual({
    kind: "unloaded",
  });
  expect(native.mock.calls).toEqual([
    ["read_stored_synced_drafts", { rid: 7, teamId, address }],
  ]);
  expect(remote).not.toHaveBeenCalled();
});

test("a cancelled list releases the native ticket without publishing", async () => {
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const controller = new AbortController();
  const reason = Error("stop snapshot");
  native.mockImplementation(async (command) =>
    command === "begin_server_draft_load" ? 19 : undefined,
  );
  const remote = vi.fn(async (_team: string, active?: AbortSignal) => {
    started();
    return new Promise<never>((_, reject) => {
      active?.addEventListener("abort", () => reject(active.reason), {
        once: true,
      });
    });
  });
  const account = storedSyncedDrafts(7, remote, whileOpen);
  const pending = account.refreshStoredSyncedDrafts(teamId, controller.signal);
  await waiting;
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  expect(native.mock.calls).toEqual([
    ["begin_server_draft_load", { rid: 7, teamId }],
    ["cancel_server_draft_load", { rid: 7, load: 19 }],
  ]);
});

test("cancelling during publication keeps the caller's abort reason after ticket removal", async () => {
  let beginPublication!: () => void;
  let removeTicket!: () => void;
  const publishing = new Promise<void>((resolve) => {
    beginPublication = resolve;
  });
  const removed = new Promise<void>((resolve) => {
    removeTicket = resolve;
  });
  const controller = new AbortController();
  const reason = new Error("Stop the pending publication");
  const account = storedSyncedDrafts(
    7,
    async () => ({ kind: "forbidden" }),
    whileOpen,
  );
  native.mockImplementation(async (command) => {
    if (command === "begin_server_draft_load") return 19;
    if (command === "publish_server_drafts") {
      beginPublication();
      await removed;
      throw "unknown_directory_load";
    }
    if (command === "cancel_server_draft_load") {
      removeTicket();
    }
  });
  const pending = account.refreshStoredSyncedDrafts(teamId, controller.signal);
  await publishing;
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  expect(native.mock.calls.map(([command]) => command)).toEqual([
    "begin_server_draft_load",
    "publish_server_drafts",
    "cancel_server_draft_load",
  ]);
});

test("only the native ticket can publish the validated snapshot", async () => {
  const remote = vi.fn(async () => ({
    kind: "available" as const,
    teamId,
    drafts: [],
  }));
  const account = storedSyncedDrafts(7, remote, whileOpen);
  native.mockImplementation(async (command) =>
    command === "begin_server_draft_load"
      ? 19
      : command === "publish_server_drafts"
        ? true
        : undefined,
  );
  await expect(account.refreshStoredSyncedDrafts(teamId)).resolves.toBe(true);
  expect(native.mock.calls).toEqual([
    ["begin_server_draft_load", { rid: 7, teamId }],
    [
      "publish_server_drafts",
      { rid: 7, load: 19, publication: { kind: "available", drafts: [] } },
    ],
    ["cancel_server_draft_load", { rid: 7, load: 19 }],
  ]);
});

test.each([false, true])(
  "only a committed refusal notifies the window (applied=%s)",
  async (applied) => {
    const remote = vi.fn(async () => ({ kind: "forbidden" as const }));
    const account = storedSyncedDrafts(7, remote, whileOpen);
    native.mockImplementation(async (command) =>
      command === "begin_server_draft_load"
        ? 19
        : command === "publish_server_drafts"
          ? applied
          : undefined,
    );
    const published = vi.fn();
    const signal = new AbortController().signal;
    await expect(
      account.refreshStoredSyncedDrafts(teamId, signal, {
        installation: true,
        published,
      }),
    ).resolves.toBe(applied);
    expect(remote).toHaveBeenCalledExactlyOnceWith(teamId, signal, true);
    expect(published.mock.calls).toEqual(applied ? [["forbidden"]] : []);
  },
);

test("a draft refresh without a ticket neither reads nor releases a list", async () => {
  native.mockResolvedValueOnce(null);
  const remote = vi.fn();
  const account = storedSyncedDrafts(7, remote, whileOpen);
  await expect(account.refreshStoredSyncedDrafts(teamId)).resolves.toBe(false);
  expect(remote).not.toHaveBeenCalled();
  expect(native.mock.calls).toEqual([
    ["begin_server_draft_load", { rid: 7, teamId }],
  ]);
});
