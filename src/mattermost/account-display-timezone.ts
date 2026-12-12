import {
  type Configuration,
  type PatchUserRequest,
  ResponseError,
  type User,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import {
  directoryProblem,
  releaseErrorBody,
} from "./account-directory-error.ts";
import {
  automaticProfileTimezone,
  defaultManualTimezone,
  deviceTimezone,
  validTimezone,
} from "./profile-timezone.ts";
import { readSearchProfile } from "./search-timezone.ts";

export const automaticTimezone = "auto";

export function accountDisplayTimezone(user: User) {
  return resolveAccountDisplayTimezone(
    automaticProfileTimezone(user),
    validTimezone(user.timezone?.manualTimezone),
  );
}

export function resolveAccountDisplayTimezone(
  automatic: boolean,
  manualZone: string | undefined,
  deviceZone?: string,
) {
  return {
    selection: automatic ? automaticTimezone : (manualZone ?? ""),
    manualZone,
    timeZone: automatic
      ? (deviceZone ?? deviceTimezone())
      : (manualZone ?? defaultManualTimezone),
  };
}

export type AccountTimezone = ReturnType<typeof accountDisplayTimezone>;

function automaticPatch(current: User) {
  return {
    useAutomaticTimezone: "true",
    automaticTimezone: deviceTimezone(),
    manualTimezone: current.timezone?.manualTimezone ?? "",
  } as const;
}

export async function patchAccountDisplayTimezone(
  config: Configuration,
  userId: string,
  selection: string,
  signal: AbortSignal,
) {
  if (selection !== automaticTimezone && !validTimezone(selection))
    throw new TypeError("Invalid account timezone selection.");
  const timezone: NonNullable<PatchUserRequest["timezone"]> =
    selection === automaticTimezone
      ? automaticPatch(await readSearchProfile(config, userId, signal))
      : {
          useAutomaticTimezone: "false",
          automaticTimezone: "",
          manualTimezone: selection,
        };
  return patchTimezone(config, userId, timezone, signal);
}

async function patchTimezone(
  config: Configuration,
  userId: string,
  timezone: NonNullable<PatchUserRequest["timezone"]>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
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
    return user;
  } catch (error) {
    if (error instanceof ResponseError) await releaseErrorBody(error);
    throw error;
  }
}

export function accountTimezoneWrites(
  config: Configuration,
  userId: string,
  lifetime: AbortSignal,
) {
  let tail = Promise.resolve();
  function inOrder<T>(work: () => Promise<T>) {
    const operation = tail.then(work);
    tail = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }
  return {
    select(selection: string, signal: AbortSignal) {
      return inOrder(() =>
        patchAccountDisplayTimezone(config, userId, selection, signal),
      );
    },
    synchronize(signal: AbortSignal) {
      return inOrder(async () => {
        const current = await readSearchProfile(config, userId, signal);
        if (!automaticProfileTimezone(current)) return current;
        const timezone = automaticPatch(current);
        if (current.timezone?.automaticTimezone === timezone.automaticTimezone)
          return current;
        // Keep ownership of a dispatched automatic patch until its response.
        // A foreground read may be replaced while a manual selection is waiting.
        try {
          return await patchTimezone(config, userId, timezone, lifetime);
        } catch (error) {
          lifetime.throwIfAborted();
          const issue = directoryProblem(error);
          if (issue === "session" || issue === "unauthorized") throw error;
          // A refused automatic update does not invalidate the signed read.
          return current;
        }
      });
    },
  };
}
