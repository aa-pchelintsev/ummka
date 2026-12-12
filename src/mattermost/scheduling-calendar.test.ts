import { expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import {
  createSchedulingCalendar,
  readSchedulingCalendar,
} from "./scheduling-calendar.ts";
import { readSearchTimezone } from "./search-timezone.ts";

const ny = createSchedulingCalendar("America/New_York");
const epoch = Date.parse;
const spring = epoch("2026-03-07T12:00:00Z");
const fall = epoch("2026-10-31T12:00:00Z");

function day(
  year: number,
  month: number,
  date: number,
  hour: number,
  minute: number,
) {
  return { year, month, day: date, hour, minute };
}

function instant(iso: string, offsetSeconds: number) {
  return { scheduledAt: epoch(iso), offsetSeconds };
}

test("the spring gap preserves input and both adjacent wall hours map exactly", () => {
  const missing = Object.freeze(day(2026, 3, 8, 2, 30));
  expect(ny.resolve(missing, spring)).toEqual({ kind: "gap" });
  expect(missing).toEqual(day(2026, 3, 8, 2, 30));
  expect(ny.resolve(day(2026, 3, 8, 1, 59), spring)).toEqual({
    kind: "ready",
    instant: instant("2026-03-08T06:59:00Z", -18_000),
  });
  expect(ny.resolve(day(2026, 3, 8, 3, 0), spring)).toEqual({
    kind: "ready",
    instant: instant("2026-03-08T07:00:00Z", -14_400),
  });
  expect(
    ny.resolve(day(2026, 3, 8, 3, 0), epoch("2026-03-08T07:00:00Z")),
  ).toEqual({
    kind: "past",
  });
});

test("Fall in New York returns both offsets until the user chooses an occurrence", () => {
  const value = day(2026, 11, 1, 1, 30);
  const first = instant("2026-11-01T05:30:00Z", -14_400);
  const second = instant("2026-11-01T06:30:00Z", -18_000);
  const ambiguous = { kind: "ambiguous", instants: [first, second] };
  expect(ny.resolve(value, fall)).toEqual(ambiguous);
  expect(ny.resolve(value, first.scheduledAt)).toEqual(ambiguous);
  expect(ny.resolve(value, first.scheduledAt, first.scheduledAt)).toEqual({
    kind: "past",
  });
  expect(ny.resolve(value, first.scheduledAt, second.scheduledAt)).toEqual({
    kind: "ready",
    instant: second,
  });
  expect(ny.resolve(value, second.scheduledAt)).toEqual({ kind: "past" });
});

test("reopening the second occurrence preserves the server instant down to milliseconds", () => {
  const previous = instant("2026-11-01T06:30:12.345Z", -18_000);
  const selection = ny.restore(previous.scheduledAt);
  expect(selection).toEqual({
    value: day(2026, 11, 1, 1, 30),
    chosenAt: previous.scheduledAt,
  });
  if (!selection) throw Error("The known schedule should reopen");
  expect(ny.resolve(selection.value, fall, selection.chosenAt)).toEqual({
    kind: "ready",
    instant: previous,
  });
  expect(
    ny.resolve({ ...selection.value, minute: 31 }, fall, selection.chosenAt),
  ).toEqual({
    kind: "ambiguous",
    instants: [
      instant("2026-11-01T05:31:00Z", -14_400),
      instant("2026-11-01T06:31:00Z", -18_000),
    ],
  });
});

test("Lord Howe repeats only half an hour and skips a different half hour", () => {
  const calendar = createSchedulingCalendar("Australia/Lord_Howe");
  expect(calendar.resolve(day(2026, 4, 5, 1, 45), spring)).toEqual({
    kind: "ambiguous",
    instants: [
      instant("2026-04-04T14:45:00Z", 39_600),
      instant("2026-04-04T15:15:00Z", 37_800),
    ],
  });
  expect(calendar.resolve(day(2026, 10, 4, 2, 15), spring)).toEqual({
    kind: "gap",
  });
  expect(calendar.resolve(day(2026, 10, 4, 2, 30), spring)).toEqual({
    kind: "ready",
    instant: instant("2026-10-03T15:30:00Z", 39_600),
  });
});

test.each([
  day(2026, 2, 29, 9, 0),
  day(2026, 13, 1, 9, 0),
  day(2026, 5, 0, 9, 0),
  day(2026, 5, 1, 24, 0),
  day(2026, 5, 1, 9, 60),
  day(2026, 5, 1, 4.5, 0),
  day(999999, 1, 1, 9, 0),
])("rejects invalid calendar fields %j", (value) => {
  expect(ny.resolve(value, spring)).toEqual({ kind: "invalid" });
});

test("ordinary civil dates accept leap days and fractional-zone offsets", () => {
  expect(
    createSchedulingCalendar("Asia/Kathmandu").resolve(
      day(2028, 2, 29, 9, 15),
      spring,
    ),
  ).toEqual({
    kind: "ready",
    instant: instant("2028-02-29T03:30:00Z", 20_700),
  });
});

test("Friday to Monday crosses DST and Sunday offers Monday morning once in the author's zone", () => {
  const monday = instant("2026-03-09T13:00:00Z", -14_400);
  expect(ny.presets(epoch("2026-03-06T22:00:00Z"))).toEqual([
    { kind: "tomorrow", instant: instant("2026-03-07T14:00:00Z", -18_000) },
    { kind: "monday", instant: monday },
  ]);
  expect(ny.presets(epoch("2026-03-09T03:30:00Z"))).toEqual([
    { kind: "tomorrow", instant: monday },
  ]);
  expect(
    ny
      .presets(epoch("2026-03-09T12:00:00Z"))
      .map(({ instant }) => instant.scheduledAt),
  ).toEqual([epoch("2026-03-10T13:00:00Z"), epoch("2026-03-16T13:00:00Z")]);
});

test("the recipient gets the date and wall clock of the selected instant", () => {
  const monday = epoch("2026-03-09T13:00:00Z");
  expect(ny.recipientTime(monday, "UTC")).toEqual({
    value: day(2026, 3, 9, 13, 0),
    otherDate: false,
  });
  expect(ny.recipientTime(monday, "Asia/Tokyo")).toEqual({
    value: day(2026, 3, 9, 22, 0),
    otherDate: false,
  });
  expect(ny.recipientTime(monday, "Pacific/Kiritimati")).toEqual({
    value: day(2026, 3, 10, 3, 0),
    otherDate: true,
  });
  expect(ny.recipientTime(monday)).toBeNull();
  const label = (hourCycle: "h12" | "h23") =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: ny.timeZone,
      hour: "numeric",
      minute: "2-digit",
      hourCycle,
    }).format(monday);
  expect(label("h12")).toMatch(/^9:00\sAM$/u);
  expect(label("h23")).toBe("09:00");
  expect(ny.restore(monday)?.chosenAt).toBe(monday);
});

test("recent uses the inclusive thirty-day local cutoff, excludes duplicates and future observations", () => {
  const now = epoch("2026-03-25T13:00:00Z");
  const updatedAt = epoch("2026-02-23T14:00:00Z");
  const scheduledAt = epoch("2026-04-04T13:00:00Z");
  const regular = ny.presets(now);
  expect(ny.presets(now, { scheduledAt, updatedAt })).toEqual([
    ...regular,
    { kind: "recent", instant: { scheduledAt, offsetSeconds: -14_400 } },
  ]);
  expect(ny.presets(now, { scheduledAt, updatedAt: updatedAt - 1 })).toEqual(
    regular,
  );
  expect(ny.presets(now, { scheduledAt, updatedAt: now })).toHaveLength(3);
  expect(ny.presets(now, { scheduledAt, updatedAt: now + 1 })).toEqual(regular);
  expect(ny.presets(now, { scheduledAt: now, updatedAt })).toEqual(regular);
  expect(
    ny.presets(now, { scheduledAt: regular[0].instant.scheduledAt, updatedAt }),
  ).toEqual(regular);
  expect(
    ny.presets(now, { scheduledAt: regular[1].instant.scheduledAt, updatedAt }),
  ).toEqual(regular);
});

test.each([
  ["2026-04-07T06:30:00Z", "2026-03-08T07:30:00Z"],
  ["2026-12-01T06:30:00Z", "2026-11-01T06:30:00Z"],
])(
  "recent resolves a calendar cutoff through a gap or fold (%s)",
  (at, cutoff) => {
    const now = epoch(at);
    const updatedAt = epoch(cutoff);
    const scheduledAt = now + 50 * 86_400_000;
    expect(ny.presets(now, { scheduledAt, updatedAt }).at(-1)?.kind).toBe(
      "recent",
    );
    expect(
      ny.presets(now, { scheduledAt, updatedAt: updatedAt - 1 }).at(-1)?.kind,
    ).not.toBe("recent");
  },
);

test("the calendar reads the signed profile once and the calculations stay local", async () => {
  const userId = "u".repeat(26);
  const basePath = "https://example.test/team/chat";
  const fetchApi = vi.fn<typeof fetch>().mockResolvedValueOnce(
    Response.json({
      id: userId,
      timezone: {
        useAutomaticTimezone: "false",
        manualTimezone: "America/New_York",
        automaticTimezone: "",
      },
    }),
  );
  const config = new Configuration({ basePath, fetchApi });
  const account = {
    readSearchTimezone: (signal?: AbortSignal) =>
      readSearchTimezone(config, userId, signal),
  };
  const calendar = await readSchedulingCalendar(account);
  expect(calendar.timeZone).toBe("America/New_York");
  calendar.presets(spring);
  calendar.resolve(day(2026, 11, 1, 1, 30), fall);
  calendar.reminderAfter(30, spring);
  calendar.reminderTomorrow(spring);
  calendar.initialReminderTime(fall);
  calendar.resolveReminder(day(2026, 11, 1, 1, 30), fall);
  expect(fetchApi).toHaveBeenCalledOnce();
  expect(fetchApi.mock.calls[0]?.[0]).toBe(basePath + "/api/v4/users/me");

  const abort = new AbortController();
  const read = vi.fn(async () => {
    abort.abort("owner retired");
    return "UTC";
  });
  await expect(
    readSchedulingCalendar({ readSearchTimezone: read }, abort.signal),
  ).rejects.toBe("owner retired");
  await expect(
    readSchedulingCalendar({ readSearchTimezone: read }, abort.signal),
  ).rejects.toBe("owner retired");
  expect(read).toHaveBeenCalledOnce();
});

function second(iso: string) {
  return epoch(iso) / 1000;
}

test("relative reminder durations cross a clock change and round once on either side of a half second", () => {
  const before = epoch("2026-03-08T06:59:59.499Z");
  expect(ny.reminderAfter(30, before)).toBe(second("2026-03-08T07:29:59Z"));
  expect(ny.reminderAfter(60, before + 1)).toBe(second("2026-03-08T08:00:00Z"));
  expect(ny.reminderAfter(120, before + 1)).toBe(
    second("2026-03-08T09:00:00Z"),
  );
  expect(ny.reminderAfter(30, Number.NaN)).toBeNull();
});

test("tomorrow starts at the zero second of 09:00 in the account calendar", () => {
  const calendar = createSchedulingCalendar("Asia/Kathmandu");
  expect(calendar.reminderTomorrow(epoch("2026-12-31T18:14:59.999Z"))).toEqual({
    targetTime: second("2027-01-01T03:15:00Z"),
    offsetSeconds: 20_700,
  });
  expect(calendar.reminderTomorrow(epoch("2026-12-31T18:15:00.499Z"))).toEqual({
    targetTime: second("2027-01-02T03:15:00Z"),
    offsetSeconds: 20_700,
  });
});

test("the initial half-hour is strictly future in the profile's civil time", () => {
  const nepal = createSchedulingCalendar("Asia/Kathmandu");
  expect(nepal.initialReminderTime(epoch("2026-12-31T18:14:59.999Z"))).toEqual({
    value: day(2027, 1, 1, 0, 0),
    targetTime: second("2026-12-31T18:15:00Z"),
  });
  expect(nepal.initialReminderTime(epoch("2026-12-31T18:15:00Z"))).toEqual({
    value: day(2027, 1, 1, 0, 30),
    targetTime: second("2026-12-31T18:45:00Z"),
  });
  expect(ny.initialReminderTime(epoch("2026-03-08T06:59:59.500Z"))).toEqual({
    value: day(2026, 3, 8, 3, 0),
    targetTime: second("2026-03-08T07:00:00Z"),
  });
  expect(ny.initialReminderTime(epoch("2026-11-01T05:55:00Z"))).toEqual({
    value: day(2026, 11, 1, 1, 0),
    targetTime: second("2026-11-01T06:00:00Z"),
  });
  const monrovia = createSchedulingCalendar("Africa/Monrovia");
  expect(monrovia.initialReminderTime(epoch("1972-01-07T00:21:00Z"))).toEqual({
    value: day(1972, 1, 7, 1, 0),
    targetTime: second("1972-01-07T01:00:00Z"),
  });
});

test("a chosen reminder occurrence stays exact and is checked again on confirmation", () => {
  const repeatedMinute = day(2026, 11, 1, 1, 17);
  const first = {
    targetTime: second("2026-11-01T05:17:00Z"),
    offsetSeconds: -14_400,
  };
  const secondOccurrence = {
    targetTime: second("2026-11-01T06:17:00Z"),
    offsetSeconds: -18_000,
  };
  expect(ny.resolveReminder(day(2026, 3, 8, 2, 17), spring)).toEqual({
    kind: "gap",
  });
  expect(ny.resolveReminder(repeatedMinute, fall)).toEqual({
    kind: "ambiguous",
    instants: [first, secondOccurrence],
  });
  expect(
    ny.resolveReminder(
      repeatedMinute,
      first.targetTime * 1000,
      first.targetTime,
    ),
  ).toEqual({
    kind: "past",
  });
  expect(
    ny.resolveReminder(
      repeatedMinute,
      first.targetTime * 1000,
      secondOccurrence.targetTime,
    ),
  ).toEqual({
    kind: "ready",
    instant: secondOccurrence,
  });
  expect(
    ny.resolveReminder(
      repeatedMinute,
      secondOccurrence.targetTime * 1000,
      secondOccurrence.targetTime,
    ),
  ).toEqual({
    kind: "past",
  });
  expect(
    ny.resolveReminder(
      repeatedMinute,
      secondOccurrence.targetTime * 1000 - 1,
      secondOccurrence.targetTime,
    ),
  ).toEqual({
    kind: "ready",
    instant: secondOccurrence,
  });
  expect(
    ny.resolveReminder(repeatedMinute, fall, secondOccurrence.targetTime + 0.5),
  ).toEqual({
    kind: "invalid",
  });
});
