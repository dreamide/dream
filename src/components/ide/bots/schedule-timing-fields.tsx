import {
  nextScheduleTime,
  SCHEDULE_MIN_INTERVAL_MINUTES,
  validateSchedule,
} from "@dream/protocol/schedule-times.js";
import { useLocale, useTranslations } from "next-intl";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ScheduleDatePicker } from "./schedule-date-picker";
import { ScheduleTimePicker } from "./schedule-time-picker";
import {
  formatWhen,
  localTimezone,
  REPEATS,
  type Repeats,
  type TimingDraft,
  timingOf,
  WEEKDAYS,
  weekdayName,
} from "./schedule-timing";

/** What is wrong with a draft's times, as a message key, or null. */
export const problemOf = (draft: TimingDraft) => {
  const timing = timingOf(draft);
  // Nothing entered yet says so by itself.
  if (!timing.spec) return "empty";
  const code = validateSchedule(timing);
  return code === null
    ? null
    : code === "too-frequent"
      ? "tooFrequent"
      : code === "in-the-past"
        ? "past"
        : "invalid";
};

export function TimingFields({
  disabled,
  draft,
  onChange,
}: {
  disabled: boolean;
  draft: TimingDraft;
  onChange: (draft: TimingDraft) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("schedules");
  const repeatsId = useId();
  const whenId = useId();
  const [date, onceTime] = draft.onceAt.split("T");
  const problem = problemOf(draft);
  const next = problem ? null : nextScheduleTime(timingOf(draft), new Date());
  const showTimezone =
    draft.repeats !== "once" && draft.timezone !== localTimezone();

  return (
    <div className="space-y-3">
      <div
        className={
          draft.repeats === "hourly" || draft.repeats === "once"
            ? "space-y-2"
            : "grid grid-cols-1 gap-3 sm:grid-cols-2"
        }
      >
        <div className="space-y-2">
          <Label htmlFor={repeatsId}>{t("repeats")}</Label>
          <Select
            disabled={disabled}
            onValueChange={(repeats) =>
              onChange({ ...draft, repeats: repeats as Repeats })
            }
            value={draft.repeats}
          >
            <SelectTrigger
              aria-label={t("repeats")}
              className="w-full"
              id={repeatsId}
            >
              {t(draft.repeats)}
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {REPEATS.map((repeats) => (
                <SelectItem key={repeats} value={repeats}>
                  {t(repeats)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {draft.repeats === "once" ? (
          <div className="space-y-2">
            <Label htmlFor={whenId}>{t("date")}</Label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <ScheduleDatePicker
                disabled={disabled}
                id={whenId}
                onChange={(day) =>
                  onChange({ ...draft, onceAt: `${day}T${onceTime}` })
                }
                value={date}
              />
              <ScheduleTimePicker
                disabled={disabled}
                onChange={(time) =>
                  onChange({ ...draft, onceAt: `${date}T${time}` })
                }
                value={onceTime}
              />
            </div>
          </div>
        ) : draft.repeats === "custom" ? (
          <div className="space-y-2">
            <Label htmlFor={whenId}>{t("cron")}</Label>
            <Input
              aria-label={t("cron")}
              className="font-mono"
              disabled={disabled}
              id={whenId}
              onChange={(event) =>
                onChange({ ...draft, cron: event.target.value })
              }
              placeholder="0 9 * * 1"
              spellCheck={false}
              value={draft.cron}
            />
          </div>
        ) : draft.repeats === "hourly" ? null : (
          <div className="space-y-2">
            <Label htmlFor={whenId}>{t("time")}</Label>
            <ScheduleTimePicker
              disabled={disabled}
              id={whenId}
              onChange={(time) => onChange({ ...draft, time })}
              value={draft.time}
            />
          </div>
        )}
      </div>

      {draft.repeats === "weekly" ? (
        <div className="space-y-2">
          <Label>{t("days")}</Label>
          <ToggleGroup
            aria-label={t("days")}
            className="w-full"
            disabled={disabled}
            multiple
            onValueChange={(days) => {
              // A week with no days has no times.
              if (days.length > 0)
                onChange({ ...draft, days: days.map(Number) });
            }}
            size="sm"
            value={draft.days.map(String)}
          >
            {WEEKDAYS.map((day) => (
              <ToggleGroupItem
                className="flex-1 px-1"
                key={day}
                value={String(day)}
              >
                {weekdayName(day, locale)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      ) : null}

      {problem === "empty" ? null : (
        <p
          className={
            problem
              ? "text-destructive text-xs"
              : "text-muted-foreground text-xs"
          }
          role="status"
        >
          {problem
            ? t(problem, { minutes: SCHEDULE_MIN_INTERVAL_MINUTES })
            : next
              ? `${t("next", { time: formatWhen(next.toISOString(), locale) })}${
                  showTimezone ? ` · ${draft.timezone}` : ""
                }`
              : null}
        </p>
      )}
    </div>
  );
}
