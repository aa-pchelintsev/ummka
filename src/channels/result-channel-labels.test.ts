import { expect, test, vi } from "vitest";
import { resultChannelLabels } from "./result-channel-labels.ts";

test("results prefer the latest sidebar, keep foreign team labels and skip stale or unknown rooms", () => {
  const local = new Map([
    ["room", { kind: "P", name: "local", displayName: "Local" }],
    ["unrelated", { kind: "O", name: "other", displayName: "Other" }],
  ]);
  const remote = {
    kind: "O",
    name: "remote",
    displayName: "Remote",
    teamId: "away",
  };
  const fetched = new Map([
    ["room", remote],
    ["away", remote],
    ["same", { ...remote, teamId: "here" }],
    ["direct", { ...remote, kind: "D", teamId: "" }],
    ["stale", remote],
  ]);
  const name = vi.fn((room: { kind: string; displayName: string }) =>
    room.kind === "D" ? "Teammate" : room.displayName,
  );
  const labels = resultChannelLabels(
    new Set(["room", "away", "same", "direct", "missing"]),
    local,
    fetched,
    name,
    "here",
    [{ id: "away", name: "Away", displayName: "", preferenceRank: null }],
  );
  expect(Object.fromEntries(labels)).toEqual({
    room: { title: "Local", kind: "P", current: true },
    away: { title: "Remote", kind: "O", current: false, team: "Away" },
    same: { title: "Remote", kind: "O", current: true },
    direct: { title: "Teammate", kind: "D", current: false },
  });
  expect(name).toHaveBeenCalledTimes(4);
});
