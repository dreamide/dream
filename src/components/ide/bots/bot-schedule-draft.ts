// A schedule as the Schedules dialog edits it: a preset (every day at a
// time, every weekday, ...) or a raw cron expression, interval or one-off
// time, and the `kind` and `spec` the Host stores for each.
import type { BotSchedule } from "@/types/ide";

export type Preset =
  | "hourly"
  | "daily"
  | "weekdays"
  | "weekly"
  | "interval"
  | "once"
  | "cron";

export const PRESETS: Preset[] = [
  "hourly",
  "daily",
  "weekdays",
  "weekly",
  "interval",
  "once",
  "cron",
];

export interface Draft {
  preset: Preset;
  /** `HH:MM`, for the daily, weekday and weekly presets. */
  time: string;
  /** 0 (Sunday) to 6, for the weekly preset. */
  weekday: number;
  minutes: string;
  /** A `datetime-local` value, in this computer's time. */
  onceAt: string;
  /**
   * The one-off time as stored, kept while `onceAt` still shows it, so an
   * edit that leaves it alone does not round it to the minute.
   */
  onceSpec: string;
  cron: string;
  timezone: string;
  prompt: string;
  missedPolicy: BotSchedule["missedPolicy"];
}

const localTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const pad = (value: number) => String(value).padStart(2, "0");

/** `M H * * D` cron parts a preset makes, when the spec is one of them. */
export const readPreset = (
  schedule: Pick<BotSchedule, "kind" | "spec">,
): { preset: Preset; time?: string; weekday?: number } => {
  if (schedule.kind === "interval") return { preset: "interval" };
  if (schedule.kind === "once") return { preset: "once" };
  const spec = schedule.spec.trim().replace(/\s+/g, " ");
  if (spec === "0 * * * *") return { preset: "hourly" };
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(spec);
  if (!match) return { preset: "cron" };
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  if (minute > 59 || hour > 23) return { preset: "cron" };
  const time = `${pad(hour)}:${pad(minute)}`;
  if (match[3] === "*") return { preset: "daily", time };
  if (match[3] === "1-5") return { preset: "weekdays", time };
  return { preset: "weekly", time, weekday: Number(match[3]) };
};

const toLocalInput = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export const draftOf = (schedule: BotSchedule | null): Draft => {
  const base: Draft = {
    cron: "0 9 * * *",
    minutes: "60",
    missedPolicy: "run-once",
    onceAt: "",
    onceSpec: "",
    preset: "daily",
    prompt: "",
    time: "09:00",
    timezone: localTimezone(),
    weekday: 1,
  };
  if (!schedule) return base;
  const read = readPreset(schedule);
  return {
    ...base,
    cron: schedule.kind === "cron" ? schedule.spec : base.cron,
    minutes: schedule.kind === "interval" ? schedule.spec : base.minutes,
    missedPolicy: schedule.missedPolicy,
    onceAt: schedule.kind === "once" ? toLocalInput(schedule.spec) : "",
    onceSpec: schedule.kind === "once" ? schedule.spec : "",
    preset: read.preset,
    prompt: schedule.prompt,
    time: read.time ?? base.time,
    timezone: schedule.timezone,
    weekday: read.weekday ?? base.weekday,
  };
};

/** The schedule's `kind` and `spec` a draft stands for. */
export const timingOf = (draft: Draft): Pick<BotSchedule, "kind" | "spec"> => {
  const [hour = "9", minute = "0"] = draft.time.split(":");
  const at = `${Number(minute)} ${Number(hour)}`;
  switch (draft.preset) {
    case "hourly":
      return { kind: "cron", spec: "0 * * * *" };
    case "daily":
      return { kind: "cron", spec: `${at} * * *` };
    case "weekdays":
      return { kind: "cron", spec: `${at} * * 1-5` };
    case "weekly":
      return { kind: "cron", spec: `${at} * * ${draft.weekday}` };
    case "interval":
      return { kind: "interval", spec: draft.minutes.trim() };
    case "once": {
      if (draft.onceSpec && draft.onceAt === toLocalInput(draft.onceSpec)) {
        return { kind: "once", spec: draft.onceSpec };
      }
      const date = new Date(draft.onceAt);
      return {
        kind: "once",
        spec: Number.isNaN(date.getTime()) ? "" : date.toISOString(),
      };
    }
    default:
      return { kind: "cron", spec: draft.cron.trim() };
  }
};

type ScheduleFields = Pick<
  BotSchedule,
  "kind" | "spec" | "timezone" | "prompt" | "missedPolicy"
>;

/**
 * The fields of `fields` that differ from `schedule`, so saving an edit
 * never puts back what someone else changed meanwhile.
 */
export const changedFields = (
  schedule: BotSchedule,
  fields: ScheduleFields,
): Partial<ScheduleFields> =>
  Object.fromEntries(
    (Object.keys(fields) as (keyof ScheduleFields)[])
      .filter((key) => fields[key] !== schedule[key])
      .map((key) => [key, fields[key]]),
  );
