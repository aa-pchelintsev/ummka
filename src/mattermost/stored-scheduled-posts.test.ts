import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { storedScheduledPosts } from "./stored-scheduled-posts.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const native = vi.mocked(invoke);
const teamId = "a".repeat(26);
const snapshot = { team: [], directChannels: [] };
const ticket = { rid: 7, load: 19 };

function setup() {
  const controller = new AbortController();
  const remote = vi.fn().mockResolvedValue(snapshot);
  const account = storedScheduledPosts(7, remote, (run) =>
    run(controller.signal),
  );
  return {
    controller,
    remote,
    refresh: () => account.refreshStoredScheduledPosts(teamId, true),
  };
}

beforeEach(() => native.mockReset().mockResolvedValue(undefined));

test("a published schedule releases the ticket once, even if the caller later aborts", async () => {
  const { controller, remote, refresh } = setup();
  const listen = vi.spyOn(controller.signal, "addEventListener");
  const detach = vi.spyOn(controller.signal, "removeEventListener");
  native.mockResolvedValueOnce(ticket.load).mockResolvedValueOnce(true);
  await expect(refresh()).resolves.toBe(true);
  expect(detach).toHaveBeenCalledExactlyOnceWith(
    "abort",
    listen.mock.calls[0][1],
  );
  controller.abort();
  expect(remote).toHaveBeenCalledExactlyOnceWith(
    teamId,
    true,
    controller.signal,
  );
  expect(native.mock.calls).toEqual([
    ["begin_schedule_load", { rid: 7, teamId, includeDirectChannels: true }],
    ["publish_schedule", { ...ticket, snapshot }],
    ["cancel_schedule_load", ticket],
  ]);
});

test("aborting before native begin resolves releases the ticket without a network read", async () => {
  const { controller, remote, refresh } = setup();
  native.mockResolvedValueOnce(ticket.load);
  const pending = refresh();
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  expect(remote).not.toHaveBeenCalled();
  expect(native).toHaveBeenCalledTimes(2);
  expect(native).toHaveBeenLastCalledWith("cancel_schedule_load", ticket);
});

test("a schedule abort during publication wins over a late native refusal", async () => {
  const { controller, refresh } = setup();
  const reason = new Error("cancel schedule");
  const order: string[] = [];
  native
    .mockResolvedValueOnce(ticket.load)
    .mockImplementationOnce(async () => {
      controller.abort(reason);
      order.push("refused");
      throw "unknown_directory_load";
    })
    .mockImplementationOnce(async (command) => {
      order.push(command);
    });
  await expect(refresh()).rejects.toBe(reason);
  expect(order).toEqual(["cancel_schedule_load", "refused"]);
  expect(native).toHaveBeenCalledTimes(3);
});

test("an unexpected release error is visible after publication", async () => {
  const { refresh } = setup();
  const failure = new Error("release");
  native
    .mockResolvedValueOnce(ticket.load)
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(failure);
  await expect(refresh()).rejects.toBe(failure);
});
