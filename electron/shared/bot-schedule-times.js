// When a Bot schedule runs (GLOSSARY.md, Bot schedule): the host fires by
// these rules and the Schedules dialog previews with them, so the two never
// disagree.
//
// - `cron`: a five-field cron expression, matched against the wall clock of
//   the schedule's IANA timezone. Each local time it names runs once: a time
//   a daylight-saving change skips runs when the clocks change, and a time
//   that happens twice runs the first time.
// - `interval`: every so many minutes, counted from when the schedule was
//   made, so a late run does not shift the ones after it.
// - `once`: one ISO time with its offset.
import { Cron } from "croner";

export const BOT_SCHEDULE_KINDS = Object.freeze(["cron", "interval", "once"]);

export const BOT_SCHEDULE_MISSED_POLICIES = Object.freeze(["run-once", "skip"]);

/** The least time between two runs of a schedule, in minutes. */
export const BOT_SCHEDULE_MIN_INTERVAL_MINUTES = 5;

/** The most an interval may be, in minutes (31 days). */
export const BOT_SCHEDULE_MAX_INTERVAL_MINUTES = 31 * 24 * 60;

/** The longest a schedule's prompt may be, in characters. */
export const BOT_SCHEDULE_PROMPT_MAX_LENGTH = 20_000;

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

const nextCronRun = (spec, timezone, after) => {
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

const intervalMinutes = (spec) => {
  const text = String(spec ?? "").trim();
  return /^\d+$/.test(text) ? Number(text) : Number.NaN;
};

/**
 * Why a schedule's times cannot be saved, as a code, or null when they can:
 * `invalid-timezone`, `invalid-cron`, `invalid-interval`, `invalid-time`,
 * `too-frequent` or `in-the-past`.
 * @param {{ kind: string, spec: string, timezone: string }} schedule
 * @param {{ now?: Date }} [options]
 * @returns {string | null}
 */
export function validateBotSchedule(
  { kind, spec, timezone },
  { now = new Date() } = {},
) {
  if (!isTimezone(timezone)) return "invalid-timezone";
  if (kind === "cron") {
    const text = String(spec ?? "").trim();
    if (text.split(/\s+/).length !== 5) return "invalid-cron";
    let runs;
    try {
      wallCronOf(text);
      runs = nextBotScheduleRuns(
        { kind, spec: text, timezone },
        now,
        CRON_GAP_SAMPLE,
      );
    } catch {
      return "invalid-cron";
    }
    if (runs.length === 0) return "invalid-cron";
    for (let index = 1; index < runs.length; index += 1) {
      if (
        runs[index].getTime() - runs[index - 1].getTime() <
        BOT_SCHEDULE_MIN_INTERVAL_MINUTES * MINUTE_MS
      ) {
        return "too-frequent";
      }
    }
    return null;
  }
  if (kind === "interval") {
    const minutes = intervalMinutes(spec);
    if (
      !Number.isInteger(minutes) ||
      minutes > BOT_SCHEDULE_MAX_INTERVAL_MINUTES
    )
      return "invalid-interval";
    if (minutes < BOT_SCHEDULE_MIN_INTERVAL_MINUTES) return "too-frequent";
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
 * Why a whole schedule cannot be saved, as a code, or null when it can: its
 * kind, missed policy and prompt, and, while it is enabled, its times.
 * @param {{ kind: string, spec: string, timezone: string, prompt: string,
 *   missedPolicy: string, enabled: boolean }} schedule
 * @param {{ now?: Date }} [options]
 * @returns {string | null}
 */
export function checkBotSchedule(schedule, options = {}) {
  if (!BOT_SCHEDULE_KINDS.includes(schedule.kind)) return "invalid-kind";
  if (!BOT_SCHEDULE_MISSED_POLICIES.includes(schedule.missedPolicy))
    return "invalid-missed-policy";
  const prompt = String(schedule.prompt ?? "").trim();
  if (!prompt || prompt.length > BOT_SCHEDULE_PROMPT_MAX_LENGTH)
    return "invalid-prompt";
  return schedule.enabled ? validateBotSchedule(schedule, options) : null;
}

/**
 * The first time `schedule` runs after `after`, or null when it never does
 * again. `createdAt` anchors an interval.
 * @param {{ kind: string, spec: string, timezone: string,
 *   createdAt?: string }} schedule
 * @param {Date} after
 * @returns {Date | null}
 */
export function nextBotScheduleRun(schedule, after) {
  const { createdAt, kind, spec, timezone } = schedule;
  try {
    if (kind === "cron") return nextCronRun(spec, timezone, after);
    if (kind === "interval") {
      const minutes = intervalMinutes(spec);
      if (!Number.isInteger(minutes) || minutes <= 0) return null;
      const step = minutes * MINUTE_MS;
      const anchor = Date.parse(createdAt ?? "");
      const start = Number.isNaN(anchor) ? after.getTime() : anchor;
      // Never the creation time itself, even with the clock set back.
      const count = Math.max(
        1,
        Math.floor((after.getTime() - start) / step) + 1,
      );
      return new Date(start + count * step);
    }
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
 * The next `count` times `schedule` runs after `after`.
 * @param {{ kind: string, spec: string, timezone: string,
 *   createdAt?: string }} schedule
 * @param {Date} after
 * @param {number} count
 * @returns {Date[]}
 */
export function nextBotScheduleRuns(schedule, after, count) {
  const runs = [];
  let from = after;
  while (runs.length < count) {
    const next = nextBotScheduleRun(schedule, from);
    if (!next) break;
    runs.push(next);
    from = next;
  }
  return runs;
}
