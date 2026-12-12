import {
  type Configuration,
  type User,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import {
  automaticProfileTimezone,
  deviceTimezone,
  selectedProfileTimezone,
} from "./profile-timezone.ts";

export async function readSearchProfile(
  config: Configuration,
  userId: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const user = await new UsersApi(config).getUser({ userId: "me" }, { signal });
  signal?.throwIfAborted();
  if (user.id !== userId)
    throw new TypeError("Unexpected search profile owner.");
  return user;
}

export async function readSearchTimezone(
  config: Configuration,
  userId: string,
  signal?: AbortSignal,
) {
  return profileSearchTimezone(await readSearchProfile(config, userId, signal));
}

export function profileSearchTimezone(user: User) {
  const selected = selectedProfileTimezone(user);
  if (selected !== undefined && typeof selected !== "string")
    throw new TypeError("Invalid profile timezone.");
  if (automaticProfileTimezone(user)) return deviceTimezone();
  return selected || "UTC";
}

export function timezoneOffsetReader(timeZone: string | undefined) {
  // A fixed Gregorian locale gives month/day/year and a 24-hour clock on both WebView floors.
  const format = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
    timeZone,
    month: "numeric",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hour12: false,
  });
  return (at: number | Date) => {
    const parts = format.format(at).match(/\d+/g);
    if (parts?.length !== 6)
      throw new RangeError("Invalid local date and time.");
    const [month, day, year, hour, minute, second] = parts.map(Number);
    const wall = new Date(0);
    wall.setUTCFullYear(year, month - 1, day);
    // Some en-US formatters display midnight as 24:xx on the same calendar date.
    wall.setUTCHours(hour % 24, minute, second);
    return wall.valueOf() / 1000 - Math.floor(Number(at) / 1000);
  };
}

export function searchTimezoneOffsetSeconds(timeZone: string, at = new Date()) {
  return timezoneOffsetReader(timeZone)(at);
}
