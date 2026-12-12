import {
  type Configuration,
  type PatchUserRequest,
  ResponseError,
  type User,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import {
  automaticProfileTimezone,
  deviceTimezone,
  validTimezone,
} from "./profile-timezone.ts";
import { readSearchProfile } from "./search-timezone.ts";

export const automaticTimezone = "auto";

export function accountDisplayTimezone(user: User) {
  const manualZone = validTimezone(user.timezone?.manualTimezone);
  const automatic = automaticProfileTimezone(user);
  return {
    selection: automatic ? automaticTimezone : (manualZone ?? ""),
    manualZone,
    timeZone: automatic ? deviceTimezone() : (manualZone ?? "UTC"),
  };
}

export type AccountTimezone = ReturnType<typeof accountDisplayTimezone>;

export async function patchAccountDisplayTimezone(
  config: Configuration,
  userId: string,
  selection: string,
  signal: AbortSignal,
) {
  if (selection !== automaticTimezone && !validTimezone(selection))
    throw new TypeError("Invalid account timezone selection.");
  const current = await readSearchProfile(config, userId, signal);
  const timezone: NonNullable<PatchUserRequest["timezone"]> =
    selection === automaticTimezone
      ? {
          useAutomaticTimezone: "true",
          automaticTimezone: deviceTimezone(),
          manualTimezone: validTimezone(current.timezone?.manualTimezone) ?? "",
        }
      : {
          useAutomaticTimezone: "false",
          automaticTimezone: "",
          manualTimezone: selection,
        };
  try {
    const user = await new UsersApi(config).patchUser(
      { userId: "me", patchUserRequest: { timezone } },
      { signal },
    );
    signal.throwIfAborted();
    if (user.id !== userId)
      throw new TypeError("Unexpected account timezone profile owner.");
    if (
      user.timezone?.useAutomaticTimezone !== timezone.useAutomaticTimezone ||
      user.timezone.automaticTimezone !== timezone.automaticTimezone ||
      user.timezone.manualTimezone !== timezone.manualTimezone
    )
      throw new TypeError("Mattermost did not confirm the requested timezone.");
  } catch (error) {
    if (error instanceof ResponseError) await releaseErrorBody(error);
    throw error;
  }
}
