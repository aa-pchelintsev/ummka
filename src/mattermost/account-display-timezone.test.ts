import { expect, test } from "vitest";
import { Configuration, type Timezone } from "../../vendor/mattermost/index.js";
import { accountTimezoneWrites } from "./account-display-timezone.ts";
import { deviceTimezone } from "./profile-timezone.ts";

test("a manual choice waits for a dispatched automatic refresh and stays in effect", async () => {
  const id = "u".repeat(26);
  const account = new AbortController();
  const foreground = new AbortController();
  const manual = new AbortController();
  const device = deviceTimezone();
  // The signed server value can name a zone missing from this device's Intl data.
  const savedManual = "America/Unlisted_Zone";
  let timeZone: Timezone = {
    useAutomaticTimezone: "true",
    automaticTimezone:
      device === "Europe/Berlin" ? "Asia/Tokyo" : "Europe/Berlin",
    manualTimezone: savedManual,
  };
  const requests: Timezone[] = [];
  let entered!: () => void;
  const dispatch = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release!: () => void;
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const config = new Configuration({
    basePath: "https://example.test/mattermost",
    fetchApi: async (url, init) => {
      if (init?.method === "PUT") {
        expect(url).toBe(
          "https://example.test/mattermost/api/v4/users/me/patch",
        );
        const { timezone } = JSON.parse(String(init.body));
        requests.push(timezone);
        if (timezone.useAutomaticTimezone === "true") {
          expect(init.signal?.aborted).toBe(false);
          entered();
          await delay;
          expect(init.signal?.aborted).toBe(false);
        }
        timeZone = timezone;
      }
      return Response.json({ id, timezone: timeZone });
    },
  });
  const writes = accountTimezoneWrites(config, id, account.signal);
  const refreshing = writes.synchronize(foreground.signal);
  await dispatch;
  foreground.abort();
  const choosing = writes.select("Asia/Vladivostok", manual.signal);
  await Promise.resolve();
  expect(requests).toEqual([
    {
      useAutomaticTimezone: "true",
      automaticTimezone: device,
      manualTimezone: savedManual,
    },
  ]);
  release();
  await refreshing;
  await choosing;
  await writes.synchronize(manual.signal);
  expect(requests).toHaveLength(2);
  expect(timeZone).toEqual({
    useAutomaticTimezone: "false",
    automaticTimezone: "",
    manualTimezone: "Asia/Vladivostok",
  });
});

test("a refused automatic update still returns the signed setting", async () => {
  const id = "u".repeat(26);
  const signal = new AbortController().signal;
  const profile = {
    id,
    timezone: {
      useAutomaticTimezone: "true",
      automaticTimezone: "",
      manualTimezone: "Asia/Kathmandu",
    },
  };
  let first = true;
  const config = new Configuration({
    basePath: "https://example.test/mattermost",
    fetchApi: async (_url, init) => {
      if (init?.method !== "PUT") return Response.json(profile);
      if (first) {
        first = false;
        return new Response(null, { status: 503 });
      }
      const { timezone } = JSON.parse(String(init.body));
      return Response.json({ id, timezone });
    },
  });
  const writes = accountTimezoneWrites(config, id, signal);
  await expect(writes.synchronize(signal)).resolves.toMatchObject(profile);
  await expect(
    writes.select("Asia/Vladivostok", signal),
  ).resolves.toMatchObject({
    timezone: {
      useAutomaticTimezone: "false",
      manualTimezone: "Asia/Vladivostok",
    },
  });
});
