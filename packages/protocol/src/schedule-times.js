// When a schedule starts its chats (GLOSSARY.md, Schedule): the Host starts
// them by these rules and the form previews the next time with them, so the
// two never disagree.
//
// - `cron`: a five-field cron expression, matched against the wall clock of
//   the schedule's IANA timezone. Each local time it names comes once: a time
//   a daylight-saving change skips comes when the clocks change, and a time
//   that happens twice comes the first time.
// - `once`: one ISO time with its offset.
import { Cron } from "croner";

export const SCHEDULE_KINDS = Object.freeze(
  /** @type {const} */ (["cron", "once"]),
);

/** The least time between two chats of a schedule, in minutes. */
export const SCHEDULE_MIN_INTERVAL_MINUTES = 5;

/** The longest a schedule's title may be, in characters. */
export const SCHEDULE_TITLE_MAX_LENGTH = 200;

/** The longest a schedule's prompt may be, in characters. */
export const SCHEDULE_PROMPT_MAX_LENGTH = 20_000;

/** The longest name a schedule takes from its prompt. */
const SCHEDULE_NAME_LENGTH = 80;

/**
 * @typedef {{ kind: string, spec: string, timezone: string }} ScheduleTiming
 */

/**
 * What a schedule is called: its title when given, else the first line of
 * its prompt.
 * @param {string | { prompt: string, title?: string | null }} schedule
 */
export const scheduleName = (schedule) => {
  const title =
    typeof schedule === "string" ? "" : (schedule.title ?? "").trim();
  if (title) return title;
  const prompt = typeof schedule === "string" ? schedule : schedule.prompt;
  const line = prompt.trim().split("\n")[0].trim();
  return line.length > SCHEDULE_NAME_LENGTH
    ? `${line.slice(0, SCHEDULE_NAME_LENGTH - 1).trimEnd()}…`
    : line;
};

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

// How many upcoming cron times are checked for two that are too close.
const CRON_GAP_SAMPLE = 50;
// How many matching wall times are tried for one that is still ahead.
const CRON_SEARCH_LIMIT = 1_000;

const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

const formatters = new Map();
const formatterOf = (timezone) => {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      day: "numeric",
      hour: "numeric",
      hourCycle: "h23",
      minute: "numeric",
      month: "numeric",
      second: "numeric",
      timeZone: timezone,
      year: "numeric",
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
};

const isTimezone = (timezone) => {
  if (typeof timezone !== "string" || !timezone) return false;
  try {
    formatterOf(timezone);
    return true;
  } catch {
    return false;
  }
};

/** The wall clock in `timezone` at `instant`, as milliseconds read as UTC. */
const wallOf = (instant, timezone) => {
  const fields = {};
  for (const part of formatterOf(timezone).formatToParts(new Date(instant))) {
    fields[part.type] = Number(part.value);
  }
  return Date.UTC(
    fields.year,
    fields.month - 1,
    fields.day,
    fields.hour % 24,
    fields.minute,
    fields.second,
  );
};

const offsetAt = (instant, timezone) =>
  wallOf(instant, timezone) - Math.floor(instant / 1000) * 1000;

/**
 * The first instant whose wall clock in `timezone` reads `wall`, or, for a
 * wall time a daylight-saving change skips, the instant the clocks change.
 */
const instantOfWall = (wall, timezone) => {
  const offsetBefore = offsetAt(wall - DAY_MS, timezone);
  const offsetAfter = offsetAt(wall + DAY_MS, timezone);
  const candidates = [wall - offsetBefore, wall - offsetAfter];
  const matches = candidates.filter(
    (instant) => wallOf(instant, timezone) === wall,
  );
  if (matches.length > 0) return Math.min(...matches);
  // In the gap: find the minute the offset changes.
  let low = Math.floor(Math.min(...candidates) / MINUTE_MS);
  let high = Math.ceil(Math.max(...candidates) / MINUTE_MS);
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (offsetAt(middle * MINUTE_MS, timezone) === offsetAfter) high = middle;
    else low = middle;
  }
  return high * MINUTE_MS;
};

// A cron pattern matched against a wall clock read as UTC.
const wallCronOf = (spec) =>
  new Cron(String(spec).trim(), { paused: true, timezone: "UTC" });

const nextCronTime = (spec, timezone, after) => {
  const cron = wallCronOf(spec);
  let from = new Date(wallOf(after.getTime(), timezone));
  for (let tries = 0; tries < CRON_SEARCH_LIMIT; tries += 1) {
    const wall = cron.nextRun(from);
    if (!wall) return null;
    const instant = instantOfWall(wall.getTime(), timezone);
    if (instant > after.getTime()) return new Date(instant);
    from = wall;
  }
  return null;
};

/**
 * Why a schedule's times cannot be saved, as a code, or null when they can:
 * `invalid-timezone`, `invalid-cron`, `invalid-time`, `too-frequent`,
 * `in-the-past` or `invalid-kind`.
 * @param {ScheduleTiming} schedule
 * @param {{ now?: Date }} [options]
 * @returns {string | null}
 */
export function validateSchedule(
  { kind, spec, timezone },
  { now = new Date() } = {},
) {
  if (!isTimezone(timezone)) return "invalid-timezone";
  if (kind === "cron") {
    const text = String(spec ?? "").trim();
    if (text.split(/\s+/).length !== 5) return "invalid-cron";
    let times;
    try {
      wallCronOf(text);
      times = nextScheduleTimes(
        { kind, spec: text, timezone },
        now,
        CRON_GAP_SAMPLE,
      );
    } catch {
      return "invalid-cron";
    }
    if (times.length === 0) return "invalid-cron";
    for (let index = 1; index < times.length; index += 1) {
      if (
        times[index].getTime() - times[index - 1].getTime() <
        SCHEDULE_MIN_INTERVAL_MINUTES * MINUTE_MS
      ) {
        return "too-frequent";
      }
    }
    return null;
  }
  if (kind === "once") {
    const text = String(spec ?? "").trim();
    const at = Date.parse(text);
    if (!ISO_WITH_OFFSET.test(text) || Number.isNaN(at)) return "invalid-time";
    if (at <= now.getTime()) return "in-the-past";
    return null;
  }
  return "invalid-kind";
}

/**
 * The first time of `schedule` after `after`, or null when there is none.
 * @param {ScheduleTiming} schedule
 * @param {Date} after
 * @returns {Date | null}
 */
export function nextScheduleTime(schedule, after) {
  const { kind, spec, timezone } = schedule;
  try {
    if (kind === "cron") return nextCronTime(spec, timezone, after);
    if (kind === "once") {
      const at = Date.parse(String(spec));
      return !Number.isNaN(at) && at > after.getTime() ? new Date(at) : null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * The next `count` times of `schedule` after `after`.
 * @param {ScheduleTiming} schedule
 * @param {Date} after
 * @param {number} count
 * @returns {Date[]}
 */
export function nextScheduleTimes(schedule, after, count) {
  const times = [];
  let from = after;
  while (times.length < count) {
    const next = nextScheduleTime(schedule, from);
    if (!next) break;
    times.push(next);
    from = next;
  }
  return times;
}
