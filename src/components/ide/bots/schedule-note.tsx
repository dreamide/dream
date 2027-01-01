import type {
  ChatSchedule,
  ScheduleSkip,
} from "@dream/protocol/types/schedules.js";
import { useLocale, useTranslations } from "next-intl";
import { formatWhen, formatWhenBeside } from "./schedule-timing";

/** Why a schedule passed over one or more of its times, in words. */
export const useSkipText = () => {
  const locale = useLocale();
  const t = useTranslations("schedules");
  return ({ chatStartedAt, count, lastAt, reason }: ScheduleSkip) =>
    t(reason === "waiting" ? "skippedWaiting" : "skippedRunning", {
      chat: formatWhen(chatStartedAt, locale),
      count,
      time: formatWhen(lastAt, locale),
    });
};

/** Above a chat a schedule started late, or after passing over some times. */
export function ScheduleNote({ schedule }: { schedule: ChatSchedule }) {
  const locale = useLocale();
  const t = useTranslations("schedules");
  const skipText = useSkipText();
  const { dueAt, late, skipped, startedAt } = schedule;
  if (!skipped && !(late && dueAt)) return null;
  return (
    <div className="space-y-1 px-2 pb-4 text-center text-muted-foreground text-xs">
      {late && dueAt ? (
        <p>
          {t("late", {
            due: formatWhen(dueAt, locale),
            started: formatWhenBeside(startedAt, dueAt, locale),
          })}
        </p>
      ) : null}
      {skipped ? <p>{skipText(skipped)}</p> : null}
    </div>
  );
}
