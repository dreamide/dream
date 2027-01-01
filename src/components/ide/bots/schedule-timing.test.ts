import { describe, expect, test } from "vitest";
import {
  describeTiming,
  formatWhenBeside,
  localTimezone,
  timingDraftOf,
  timingOf,
} from "./schedule-timing";

const timezone = localTimezone();
const cron = (spec: string, zone = timezone) => ({
  kind: "cron" as const,
  spec,
  timezone: zone,
});

describe("presets", () => {
  test.each([
    ["hourly", "0 * * * *"],
    ["daily", "30 7 * * *"],
    ["weekdays", "30 7 * * 1-5"],
    ["weekly", "30 7 * * 1,3"],
  ] as const)("%s makes a cron expression and reads back", (repeats, spec) => {
    const draft = {
      ...timingDraftOf(null),
      days: [3, 1],
      repeats,
      time: "07:30",
    };
    expect(timingOf(draft)).toEqual(cron(spec));
    const read = timingDraftOf(cron(spec));
    expect(read.repeats).toBe(repeats);
    expect(timingOf(read)).toEqual(cron(spec));
  });

  test.each([
    "15 */2 * * *",
    "0 25 * * *",
    "0 9 1 * *",
  ])("%s is the user's own expression", (spec) => {
    const draft = timingDraftOf(cron(spec));
    expect(draft.repeats).toBe("custom");
    expect(timingOf(draft)).toEqual(cron(spec));
  });

  test("an emptied time or date is no time", () => {
    const draft = timingDraftOf(null);
    expect(timingOf({ ...draft, time: "" }).spec).toBe("");
    expect(timingOf({ ...draft, onceAt: "", repeats: "once" }).spec).toBe("");
  });

  test("a new one-off time starts at a whole hour that is still to come", () => {
    const now = new Date(2026, 11, 31, 23, 40);
    const draft = timingDraftOf(null, now);
    expect(draft.onceAt).toBe("2027-01-01T01:00");
  });
});

describe("editing a schedule", () => {
  test("keeps its own timezone", () => {
    const paris = cron("0 9 * * *", "Europe/Paris");
    expect(timingOf(timingDraftOf(paris))).toEqual(paris);
  });

  test("keeps the exact one-off time until it is changed", () => {
    const once = {
      kind: "once" as const,
      spec: "2026-12-24T08:00:30.000Z",
      timezone,
    };
    const draft = timingDraftOf(once);
    expect(timingOf(draft)).toEqual(once);
    expect(timingOf({ ...draft, onceAt: "2026-12-25T08:00" }).spec).toBe(
      new Date(2026, 11, 25, 8).toISOString(),
    );
  });
});

describe("in words", () => {
  const label = (name: string) => name;
  const text = (spec: string, zone?: string) =>
    describeTiming(cron(spec, zone), "en-GB", label);

  test.each([
    ["0 * * * *", "hourly"],
    ["0 8 * * *", "daily 8:00"],
    ["5 18 * * 1-5", "weekdays 18:05"],
    ["0 8 * * 0,3,1", "Mon, Wed, Sun 8:00"],
    ["15 */2 * * *", "15 */2 * * *"],
  ])("%s", (spec, expected) => {
    expect(text(spec).replace(/\b0(\d:)/, "$1")).toBe(expected);
  });

  test("names a timezone that is not this computer's", () => {
    const other = timezone === "Asia/Tokyo" ? "Europe/Paris" : "Asia/Tokyo";
    expect(text("0 * * * *", other)).toBe(`hourly (${other})`);
  });

  test("a time on the same day is written without its date", () => {
    const due = new Date(2026, 11, 31, 8).toISOString();
    const at = (day: number) => new Date(2026, 11, day, 10, 42).toISOString();
    expect(formatWhenBeside(at(31), due, "en-GB")).toBe("10:42");
    expect(formatWhenBeside(at(30), due, "en-GB")).toContain("30 Dec");
  });
});
