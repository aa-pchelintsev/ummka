import { expect, test } from "vitest";
import { linkDestinationFailure } from "./link-destination-status.ts";

const channel = {
  status: "ready" as const,
  denied: false,
  selected: "channel",
  hasPage: true,
};
const ready = {
  timeline: "ready" as const,
  settingsReady: true,
  policyFailed: false,
  channel,
};

test.each([
  ["inaccessible", "archived"],
  ["forbidden", "unavailable"],
  ["unavailable", "unavailable"],
  ["offline", "failed"],
  ["storage", "failed"],
  ["network", "failed"],
  ["superseded", "failed"],
  ["positionLost", "failed"],
] as const)(
  "timeline %s takes priority over policy and directory errors",
  (timeline, reason) => {
    expect(
      linkDestinationFailure({
        timeline,
        settingsReady: false,
        policyFailed: true,
        channel: { ...channel, denied: true },
      }),
    ).toBe(reason);
  },
);

test("only a channel link requires the directory selection and a ready page", () => {
  const missing = { ...channel, selected: null, hasPage: false };
  expect(linkDestinationFailure({ ...ready, channel: null })).toBeNull();
  expect(linkDestinationFailure({ ...ready, channel: missing })).toBe(
    "unavailable",
  );
  expect(
    linkDestinationFailure({
      ...ready,
      timeline: "loading",
      channel: { ...missing, status: "loading" },
    }),
  ).toBeNull();
  expect(
    linkDestinationFailure({
      ...ready,
      channel: { ...channel, hasPage: false },
    }),
  ).toBe("failed");
  expect(
    linkDestinationFailure({
      ...ready,
      channel: { ...channel, status: "storage" },
    }),
  ).toBe("failed");
  expect(
    linkDestinationFailure({ ...ready, channel: { ...channel, denied: true } }),
  ).toBe("unavailable");
});

test("cached settings tolerate a failed refresh", () => {
  const stale = {
    ...ready,
    channel: { ...channel, status: "network" as const },
  };
  expect(linkDestinationFailure(stale)).toBeNull();
  expect(linkDestinationFailure({ ...stale, settingsReady: false })).toBe(
    "failed",
  );
  expect(linkDestinationFailure({ ...ready, policyFailed: true })).toBeNull();
  expect(
    linkDestinationFailure({
      ...ready,
      channel: null,
      settingsReady: false,
      policyFailed: true,
    }),
  ).toBe("failed");
});
