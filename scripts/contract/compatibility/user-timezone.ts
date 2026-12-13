import assert from "node:assert/strict";
import {
  accountTimezoneWrites,
  automaticTimezone,
  patchAccountDisplayTimezone,
} from "../../../src/mattermost/account-display-timezone.ts";
import { deviceTimezone } from "../../../src/mattermost/profile-timezone.ts";
import {
  readSearchTimezone,
  searchTimezoneOffsetSeconds,
} from "../../../src/mattermost/search-timezone.ts";
import {
  Configuration,
  PostsApi,
  SystemApi,
  type Timezone,
  UsersApi,
} from "../../../vendor/mattermost/index.js";

export async function checkUserTimezone(
  base: string,
  token: string,
  userId: string,
  teamId: string,
  postAt: (text: string, createAt: number) => Promise<string>,
) {
  const config = new Configuration({ basePath: base, accessToken: token });
  const zones = await new SystemApi(config).getSupportedTimezone();
  assert.ok(
    Array.isArray(zones) && zones.every((zone) => typeof zone === "string"),
  );
  assert.ok(zones.includes("America/New_York"));
  assert.ok(zones.includes("Asia/Kathmandu"));
  const users = new UsersApi(config);
  const posts = new PostsApi(config);
  const marker = "ummkazoneboundary";
  const eastern = await postAt(
    marker + " evening",
    Date.parse("2026-01-12T21:00:00Z"),
  );
  const western = await postAt(
    marker + " morning",
    Date.parse("2026-01-14T02:00:00Z"),
  );
  const read = async () => (await users.getUser({ userId: "me" })).timezone;
  const original = await read();
  assert.ok(original);
  assert.equal(typeof original.useAutomaticTimezone, "string");
  async function write(timezone: Timezone) {
    const result = await fetch(`${base}/api/v4/users/me/patch`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ timezone }),
    });
    assert.equal(result.status, 200);
  }
  try {
    for (const useAutomaticTimezone of ["false", "true"]) {
      const timezone = {
        useAutomaticTimezone,
        automaticTimezone: "Asia/Kathmandu",
        manualTimezone: "America/St_Johns",
      };
      await write(timezone);
      assert.deepEqual(await read(), timezone);
      const selected = await readSearchTimezone(config, userId);
      const automatic = useAutomaticTimezone === "true";
      assert.equal(
        selected,
        automatic ? deviceTimezone() : timezone.manualTimezone,
      );
      const timeZoneOffset = searchTimezoneOffsetSeconds(
        selected,
        new Date("2026-01-13T12:00:00Z"),
      );
      if (!automatic) assert.equal(timeZoneOffset, -12600);
      const found = await posts.searchPosts({
        teamId,
        searchPostsRequest: {
          terms: marker + " on:2026-01-13",
          isOrSearch: false,
          includeDeletedChannels: false,
          page: 0,
          perPage: 20,
          timeZoneOffset,
        },
      });
      const day = new Intl.DateTimeFormat("sv-SE", {
        timeZone: selected,
        dateStyle: "short",
      });
      assert.deepEqual(
        found.order,
        [
          [western, "2026-01-14T02:00:00Z"],
          [eastern, "2026-01-12T21:00:00Z"],
        ]
          .filter(
            ([, instant]) => day.format(Date.parse(instant)) === "2026-01-13",
          )
          .map(([id]) => id),
      );
    }
    const signal = new AbortController().signal;
    await write({
      useAutomaticTimezone: "true",
      automaticTimezone:
        deviceTimezone() === "Asia/Tokyo" ? "Europe/Berlin" : "Asia/Tokyo",
      manualTimezone: "America/St_Johns",
    });
    const synchronized = await accountTimezoneWrites(
      config,
      userId,
      signal,
    ).synchronize(signal);
    assert.deepEqual(synchronized.timezone, {
      useAutomaticTimezone: "true",
      automaticTimezone: deviceTimezone(),
      manualTimezone: "America/St_Johns",
    });
    assert.deepEqual(await read(), synchronized.timezone);
    await patchAccountDisplayTimezone(config, userId, "Asia/Kathmandu", signal);
    assert.deepEqual(await read(), {
      useAutomaticTimezone: "false",
      automaticTimezone: "",
      manualTimezone: "Asia/Kathmandu",
    });
    await patchAccountDisplayTimezone(
      config,
      userId,
      automaticTimezone,
      signal,
    );
    assert.deepEqual(await read(), {
      useAutomaticTimezone: "true",
      automaticTimezone: deviceTimezone(),
      manualTimezone: "Asia/Kathmandu",
    });
  } finally {
    await write(original);
  }
}
