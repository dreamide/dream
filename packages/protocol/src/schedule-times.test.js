// When a schedule starts its chats: cron in a timezone (daylight saving
// included), one-off times, and what cannot be saved.
import assert from "node:assert/strict";
import { test } from "vitest";
import {
  nextScheduleTime,
  nextScheduleTimes,
  scheduleName,
  validateSchedule,
} from "./schedule-times.js";

const at = (iso) => new Date(iso);
const iso = (dates) => dates.map((date) => date.toISOString());

test("a cron schedule runs at its local time in its timezone", () => {
  const schedule = {
    kind: "cron",
    spec: "0 9 * * 1-5",
    timezone: "America/New_York",
  };
  // Friday 2026-12-04, after 9:00 in New York: next is Monday.
  assert.deepEqual(
    iso(nextScheduleTimes(schedule, at("2026-12-04T15:00:00Z"), 2)),
    ["2026-12-07T14:00:00.000Z", "2026-12-08T14:00:00.000Z"],
  );
});

test("on a daylight-saving change a cron time keeps its local time, and a time that does not exist runs just after", () => {
  const daily = {
    kind: "cron",
    spec: "30 2 * * *",
    timezone: "America/New_York",
  };
  // 2026-03-08 has no 02:30 in New York: it runs at 03:00 local (07:00Z).
  assert.deepEqual(
    iso(nextScheduleTimes(daily, at("2026-03-07T00:00:00Z"), 3)),
    [
      "2026-03-07T07:30:00.000Z",
      "2026-03-08T07:00:00.000Z",
      "2026-03-09T06:30:00.000Z",
    ],
  );
  // In autumn 09:00 local moves from 13:00Z to 14:00Z.
  const morning = { ...daily, spec: "0 9 * * *" };
  assert.deepEqual(
    iso(nextScheduleTimes(morning, at("2026-10-31T00:00:00Z"), 2)),
    ["2026-10-31T13:00:00.000Z", "2026-11-01T14:00:00.000Z"],
  );
});

test("a cron schedule naming several hours around a daylight-saving gap runs each existing time once", () => {
  const schedule = {
    kind: "cron",
    spec: "30 1,2 * * *",
    timezone: "America/New_York",
  };
  // 01:30 EST, then the skipped 02:30 at the change (03:00 EDT), then 01:30 EDT.
  assert.deepEqual(
    iso(nextScheduleTimes(schedule, at("2026-03-08T05:00:00Z"), 3)),
    [
      "2026-03-08T06:30:00.000Z",
      "2026-03-08T07:00:00.000Z",
      "2026-03-09T05:30:00.000Z",
    ],
  );
});

test("a one-off time runs once", () => {
  const schedule = {
    kind: "once",
    spec: "2026-12-24T08:00:00.000Z",
    timezone: "UTC",
  };
  assert.equal(
    nextScheduleTime(schedule, at("2026-12-01T00:00:00Z")).toISOString(),
    "2026-12-24T08:00:00.000Z",
  );
  assert.equal(nextScheduleTime(schedule, at("2026-12-24T08:00:00Z")), null);
});

test("what cannot be saved says why", () => {
  const now = at("2026-12-01T00:00:00Z");
  const check = (schedule) =>
    validateSchedule({ timezone: "UTC", ...schedule }, { now });
  assert.equal(check({ kind: "cron", spec: "0 9 * * *" }), null);
  assert.equal(
    check({ kind: "cron", spec: "0 9 * * *", timezone: "Mars/Olympus" }),
    "invalid-timezone",
  );
  assert.equal(check({ kind: "cron", spec: "not cron" }), "invalid-cron");
  // Seconds are not a field here.
  assert.equal(check({ kind: "cron", spec: "0 0 9 * * *" }), "invalid-cron");
  assert.equal(check({ kind: "cron", spec: "* * * * *" }), "too-frequent");
  // Two times a minute apart once a day are still too close.
  assert.equal(check({ kind: "cron", spec: "0,1 9 * * *" }), "too-frequent");
  assert.equal(
    check({ kind: "once", spec: "2026-11-30T00:00:00Z" }),
    "in-the-past",
  );
  assert.equal(check({ kind: "once", spec: "soon" }), "invalid-time");
  // A one-off time needs its offset: without one it means a different
  // instant in every timezone.
  assert.equal(
    check({ kind: "once", spec: "2026-12-24T08:00:00" }),
    "invalid-time",
  );
  assert.equal(
    check({ kind: "once", spec: "2026-12-24T08:00:00+01:00" }),
    null,
  );
});

test("a schedule is called by its title, or the first line of its prompt", () => {
  assert.equal(
    scheduleName({
      prompt: "\n  Morning news \nIn five points.",
      title: "  Daily briefing ",
    }),
    "Daily briefing",
  );
  assert.equal(
    scheduleName({ prompt: "\n  Morning news \nIn five points.", title: "  " }),
    "Morning news",
  );
  assert.equal(
    scheduleName("\n  Morning news \nIn five points."),
    "Morning news",
  );
  assert.equal(scheduleName("a".repeat(200)).length, 80);
});
