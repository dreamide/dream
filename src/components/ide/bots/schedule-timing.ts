// When a schedule starts its chats, as the form edits it: a preset (every
// day at a time, on some weekdays, ...), one time, or a cron expression of
// the user's own, and the `kind` and `spec` the Host stores for each. Also
// how the sidebar writes them out.
import type { Schedule } from "@dream/protocol/types/schedules.js";

export const REPEATS = [
  "once",
  "hourly",
  "daily",
  "weekdays",
  "weekly",
  "custom",
] as const;

export type Repeats = (typeof REPEATS)[number];

/** Monday first; 0 is Sunday, as in a cron expression. */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

export interface TimingDraft {
  repeats: Repeats;
  /** `HH:MM`, for the daily, weekday and weekly presets. */
  time: string;
  /** For the weekly preset: 0 (Sunday) to 6. */
  days: number[];
  /** A `datetime-local` value, in this computer's time. */
  onceAt: string;
  /**
   * The one-off time as stored, kept while `onceAt` still shows it, so an
   * edit that leaves it alone does not round it to the minute.
   */
  onceSpec: string;
  cron: string;
  timezone: string;
}

type Timing = Pick<Schedule, "kind" | "spec" | "timezone">;

export const localTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone;

const pad = (value: number) => String(value).padStart(2, "0");

const toLocalInput = (date: Date) =>
  Number.isNaN(date.getTime())
    ? ""
    : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** The preset `timing` is one of, with its time and days. */
const readPreset = ({
  kind,
  spec,
}: Pick<Timing, "kind" | "spec">): Partial<TimingDraft> & {
  repeats: Repeats;
} => {
  if (kind === "once") return { repeats: "once" };
  const text = spec.trim().replace(/\s+/g, " ");
  if (text === "0 * * * *") return { repeats: "hourly" };
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6](?:,[0-6])*)$/.exec(
    text,
  );
  const minute = Number(match?.[1]);
  const hour = Number(match?.[2]);
  if (!match || minute > 59 || hour > 23) return { repeats: "custom" };
  const time = `${pad(hour)}:${pad(minute)}`;
  if (match[3] === "*") return { repeats: "daily", time };
  if (match[3] === "1-5") return { repeats: "weekdays", time };
  return { days: match[3].split(",").map(Number), repeats: "weekly", time };
};

/** The next whole hour, at least half an hour away. */
const soon = (now: Date) => {
  const at = new Date(now.getTime() + 90 * 60_000);
  at.setMinutes(0, 0, 0);
  return at;
};

/** What the form starts from: a schedule's times, or every day at nine. */
export const timingDraftOf = (
  timing: Timing | null,
  now = new Date(),
): TimingDraft => ({
  cron: timing?.kind === "cron" ? timing.spec : "0 9 * * *",
  days: [1],
  onceAt: toLocalInput(
    timing?.kind === "once" ? new Date(timing.spec) : soon(now),
  ),
  onceSpec: timing?.kind === "once" ? timing.spec : "",
  time: "09:00",
  timezone: timing?.timezone ?? localTimezone(),
  ...(timing ? readPreset(timing) : { repeats: "daily" }),
});

/** The times a draft stands for. */
export const timingOf = (draft: TimingDraft): Timing => {
  const { timezone } = draft;
  const [hour, minute] = draft.time.split(":").map(Number);
  const daily = (days: string): Timing => ({
    kind: "cron",
    // An emptied time field is no time, rather than midnight.
    spec: draft.time ? `${minute} ${hour} * * ${days}` : "",
    timezone,
  });
  switch (draft.repeats) {
    case "hourly":
      return { kind: "cron", spec: "0 * * * *", timezone };
    case "daily":
      return daily("*");
    case "weekdays":
      return daily("1-5");
    case "weekly":
      return daily([...draft.days].sort((a, b) => a - b).join(","));
    case "once": {
      const at = new Date(draft.onceAt);
      const kept =
        draft.onceSpec &&
        draft.onceAt === toLocalInput(new Date(draft.onceSpec));
      return {
        kind: "once",
        spec: kept
          ? draft.onceSpec
          : Number.isNaN(at.getTime())
            ? ""
            : at.toISOString(),
        timezone,
      };
    }
    default:
      return { kind: "cron", spec: draft.cron.trim(), timezone };
  }
};

/** A weekday's short name, 0 being Sunday. */
export const weekdayName = (day: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short" }).format(
    // 4 January 1970 was a Sunday.
    Date.UTC(1970, 0, 4 + day),
  );

const isSameDay = (left: Date, right: Date) =>
  left.toDateString() === right.toDateString();

/** A date and time on this computer's clock, "Thu, Dec 31, 8:00 AM". */
export const formatWhen = (iso: string, locale: string, now = new Date()) => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    weekday: "short",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(at);
};

/** As `formatWhen`, but only the time when it is on the day of `beside`. */
export const formatWhenBeside = (
  iso: string,
  beside: string,
  locale: string,
) => {
  const at = new Date(iso);
  return isSameDay(at, new Date(beside))
    ? new Intl.DateTimeFormat(locale, {
        hour: "numeric",
        minute: "2-digit",
      }).format(at)
    : formatWhen(iso, locale);
};

/** A schedule's times in a few words, "Weekdays 8:00 AM". */
export const describeTiming = (
  timing: Timing,
  locale: string,
  label: (repeats: "hourly" | "daily" | "weekdays") => string,
) => {
  if (timing.kind === "once") return formatWhen(timing.spec, locale);
  const { days = [], repeats, time = "" } = readPreset(timing);
  const [hour, minute] = time.split(":").map(Number);
  const clock =
    time &&
    new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
    }).format(Date.UTC(1970, 0, 1, hour, minute));
  const text =
    repeats === "hourly"
      ? label("hourly")
      : repeats === "daily" || repeats === "weekdays"
        ? `${label(repeats)} ${clock}`
        : repeats === "weekly"
          ? `${WEEKDAYS.filter((day) => days.includes(day))
              .map((day) => weekdayName(day, locale))
              .join(", ")} ${clock}`
          : timing.spec;
  return timing.timezone === localTimezone()
    ? text
    : `${text} (${timing.timezone})`;
};

/** When the first of these schedules starts a chat next, in words. */
export const nextRunOf = (
  schedules: readonly Pick<Schedule, "nextAt">[],
  locale: string,
) => {
  const [next] = schedules
    .flatMap(({ nextAt }) => nextAt ?? [])
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return next ? formatWhen(next, locale) : null;
};
