import type { User } from "../../vendor/mattermost/index.js";

export const defaultManualTimezone = "UTC";

export function selectedProfileTimezone({ timezone }: User) {
  return timezone?.useAutomaticTimezone === "true"
    ? timezone.automaticTimezone
    : timezone?.manualTimezone;
}

export function visibleProfileTimezone(user: User) {
  return validTimezone(selectedProfileTimezone(user));
}

export function validTimezone(selected: unknown) {
  // Modern Intl also accepts numeric UTC offsets. Profiles name an IANA zone.
  if (typeof selected !== "string" || !selected || /^[+-]/u.test(selected))
    return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: selected });
    return selected;
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

export function automaticProfileTimezone({ timezone }: User) {
  return (
    timezone?.useAutomaticTimezone === "true" ||
    (timezone?.useAutomaticTimezone === undefined && !timezone?.manualTimezone)
  );
}

export function deviceTimezone() {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}
