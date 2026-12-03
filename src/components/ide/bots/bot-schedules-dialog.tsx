// One Bot's schedules: when it works on its own, what it does then, and Run
// now; and, on its History tab, what its runs came to (bot-history.tsx). The times shown and previewed follow the same rules the Host fires
// by (electron/shared/bot-schedule-times.js). Mounted once in the shell;
// opened through bot-schedules-state.ts.
import { CalendarClock, Pencil, Play, Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import type { BotSchedule } from "@/types/ide";
import {
  nextBotScheduleRuns,
  validateBotSchedule,
} from "../../../../electron/shared/bot-schedule-times.js";
import { useBots } from "./bot-catalog";
import { BotHistoryView } from "./bot-history";
import {
  changedFields,
  type Draft,
  draftOf,
  PRESETS,
  type Preset,
  readPreset,
  timingOf,
} from "./bot-schedule-draft";
import { botSchedulesKey, useBotSchedulesState } from "./bot-schedules-state";
import { BotWhereNote } from "./bot-where";

const PROMPT_MAX_CHARS = 20_000;
const PREVIEW_COUNT = 5;

const ERROR_CODES = [
  "invalid-timezone",
  "invalid-cron",
  "invalid-interval",
  "invalid-time",
  "too-frequent",
  "in-the-past",
  "invalid-prompt",
  "conflict",
  "overlap",
  "bot-limit",
  "schedule-limit",
] as const;
type ErrorCode = (typeof ERROR_CODES)[number];

const useErrorText = () => {
  const t = useTranslations("bots");
  return (code: ErrorCode) =>
    ({
      "in-the-past": t("errorInPast"),
      "invalid-cron": t("errorInvalidCron"),
      "invalid-interval": t("errorInvalidInterval"),
      "invalid-prompt": t("errorInvalidPrompt"),
      "invalid-time": t("errorInvalidTime"),
      "invalid-timezone": t("errorInvalidTimezone"),
      "too-frequent": t("errorTooFrequent"),
      "bot-limit": t("errorBotLimit"),
      conflict: t("errorConflict"),
      overlap: t("errorOverlap"),
      "schedule-limit": t("errorScheduleLimit"),
    })[code];
};

const asErrorCode = (value: string | null): ErrorCode | null =>
  ERROR_CODES.find((code) => code === value) ?? null;

/** A failed request's message: a known code in words, or what it said. */
const useFailureText = () => {
  const errorText = useErrorText();
  return (error: unknown) => {
    const message = getApiErrorMessage(error, "");
    const code = asErrorCode(message);
    return code ? errorText(code) : message;
  };
};

const useWeekdayNames = () => {
  const locale = useLocale();
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, {
      timeZone: "UTC",
      weekday: "long",
    });
    // 2026-01-04 was a Sunday.
    return Array.from({ length: 7 }, (_, day) =>
      format.format(new Date(Date.UTC(2026, 0, 4 + day))),
    );
  }, [locale]);
};

const useFormatTime = () => {
  const locale = useLocale();
  return (iso: string | Date, timeZone: string) => {
    try {
      return new Intl.DateTimeFormat(locale, {
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        month: "short",
        timeZone,
        timeZoneName: "short",
        weekday: "short",
      }).format(new Date(iso));
    } catch {
      return new Date(iso).toLocaleString(locale);
    }
  };
};

/** What a schedule's times are, in a few words. */
const useSummary = () => {
  const t = useTranslations("bots");
  const weekdays = useWeekdayNames();
  const formatTime = useFormatTime();
  return (schedule: BotSchedule) => {
    const read = readPreset(schedule);
    switch (read.preset) {
      case "hourly":
        return t("summaryHourly");
      case "daily":
        return t("summaryDaily", { time: read.time ?? "" });
      case "weekdays":
        return t("summaryWeekdays", { time: read.time ?? "" });
      case "weekly":
        return t("summaryWeekly", {
          day: weekdays[read.weekday ?? 0],
          time: read.time ?? "",
        });
      case "interval":
        return t("summaryInterval", { minutes: Number(schedule.spec) });
      case "once":
        return t("summaryOnce", {
          time: formatTime(schedule.spec, schedule.timezone),
        });
      default:
        return t("summaryCron", { spec: schedule.spec });
    }
  };
};

export const BotSchedulesDialog = () => {
  const t = useTranslations("bots");
  const target = useBotSchedulesState((state) => state.target);
  const setTarget = useBotSchedulesState((state) => state.setTarget);
  const bots = useBots();
  const bot = target
    ? bots.find(
        (item) => item.hostId === target.hostId && item.id === target.botId,
      )
    : undefined;
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) setTarget(null);
      }}
      open={target !== null}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl sm:p-8">
        {target ? (
          <SchedulesView
            botId={target.botId}
            hostId={target.hostId}
            key={botSchedulesKey(target.hostId, target.botId)}
            name={bot?.name ?? t("bots")}
            view={target.view ?? "schedules"}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
};

const SchedulesView = ({
  botId,
  hostId,
  name,
  view,
}: {
  botId: string;
  hostId: string;
  name: string;
  view: "schedules" | "history";
}) => {
  const t = useTranslations("bots");
  const version = useBotSchedulesState(
    (state) => state.versions[botSchedulesKey(hostId, botId)] ?? 0,
  );
  const [schedules, setSchedules] = useState<BotSchedule[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<BotSchedule | "new" | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const summary = useSummary();
  const formatTime = useFormatTime();
  const failureText = useFailureText();
  const setTarget = useBotSchedulesState((state) => state.setTarget);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` asks for a fresh list.
  useEffect(() => {
    let current = true;
    apiClient
      .listBotSchedules({ botId }, { hostId })
      .then(({ schedules: list }) => {
        if (!current) return;
        setSchedules(list);
        setLoadError(null);
      })
      .catch((error) => {
        if (current) setLoadError(getApiErrorMessage(error, ""));
      });
    return () => {
      current = false;
    };
  }, [botId, hostId, version]);

  // This window's own changes come back as echoes it skips: it says so
  // itself, for this list and for whatever else follows the Bot's schedules.
  const refresh = () => useBotSchedulesState.getState().changed(hostId, botId);

  const setEnabled = async (schedule: BotSchedule, enabled: boolean) => {
    setBusyId(schedule.id);
    try {
      await apiClient.updateBotSchedule(
        { enabled, expectedUpdatedAt: schedule.updatedAt, id: schedule.id },
        { hostId },
      );
      refresh();
    } catch (error) {
      toast.error(t("unableToSaveSchedule"), {
        description: failureText(error),
      });
      refresh();
    } finally {
      setBusyId(null);
    }
  };

  const runNow = async (schedule: BotSchedule) => {
    setBusyId(schedule.id);
    try {
      await apiClient.runBotSchedule({ id: schedule.id }, { hostId });
      toast.success(t("runStarted"));
      refresh();
    } catch (error) {
      toast.error(t("unableToRunSchedule"), {
        description: failureText(error),
      });
    } finally {
      setBusyId(null);
    }
  };

  if (editing) {
    return (
      <ScheduleForm
        botId={botId}
        hostId={hostId}
        onDone={() => {
          setEditing(null);
          refresh();
        }}
        schedule={editing === "new" ? null : editing}
      />
    );
  }

  return (
    <div className="space-y-6">
      <DialogHeader>
        <DialogTitle className="text-base leading-6">
          {view === "history"
            ? t("historyFor", { name })
            : t("schedulesFor", { name })}
        </DialogTitle>
        <DialogDescription>
          {view === "history"
            ? t("historyDescription", { name })
            : t("schedulesDescription", { name })}
        </DialogDescription>
      </DialogHeader>
      <Tabs
        onValueChange={(value) =>
          setTarget({ botId, hostId, view: value as typeof view })
        }
        value={view}
      >
        <TabsList>
          <TabsTrigger value="schedules">{t("schedules")}</TabsTrigger>
          <TabsTrigger value="history">{t("history")}</TabsTrigger>
        </TabsList>
        <TabsContent className="space-y-6 pt-4" value="history">
          <BotHistoryView botId={botId} hostId={hostId} />
        </TabsContent>
        <TabsContent className="space-y-6 pt-4" value="schedules">
          <BotWhereNote hostId={hostId} />
          {loadError ? (
            <p className="text-destructive text-sm" role="alert">
              {t("unableToLoadSchedules")} {loadError}
            </p>
          ) : null}
          {schedules === null && !loadError ? (
            <div className="flex justify-center py-6">
              <Spinner className="size-5" />
            </div>
          ) : null}
          {schedules?.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-6 text-center text-muted-foreground text-sm">
              <CalendarClock className="size-6" />
              {t("noSchedules")}
            </div>
          ) : null}
          {schedules && schedules.length > 0 ? (
            <ul className="space-y-2">
              {schedules.map((schedule) => (
                <li
                  className="flex items-start gap-3 rounded-lg border p-3"
                  key={schedule.id}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <p
                      className="font-medium text-sm"
                      id={`schedule-${schedule.id}`}
                    >
                      {summary(schedule)}
                    </p>
                    <p className="line-clamp-2 text-muted-foreground text-sm">
                      {schedule.prompt}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {schedule.enabled && schedule.nextRunAt
                        ? t("nextRun", {
                            time: formatTime(
                              schedule.nextRunAt,
                              schedule.timezone,
                            ),
                          })
                        : schedule.enabled
                          ? t("noNextRun")
                          : t("paused")}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Switch
                      aria-describedby={`schedule-${schedule.id}`}
                      aria-label={t("enableSchedule")}
                      checked={schedule.enabled}
                      disabled={busyId === schedule.id}
                      onCheckedChange={(checked) =>
                        void setEnabled(schedule, checked)
                      }
                      title={t("enableSchedule")}
                    />
                    <Button
                      aria-describedby={`schedule-${schedule.id}`}
                      aria-label={t("runNow")}
                      disabled={busyId === schedule.id}
                      onClick={() => void runNow(schedule)}
                      size="icon-sm"
                      title={t("runNow")}
                      type="button"
                      variant="ghost"
                    >
                      <Play className="size-3.5" />
                    </Button>
                    <Button
                      aria-describedby={`schedule-${schedule.id}`}
                      aria-label={t("editSchedule")}
                      onClick={() => setEditing(schedule)}
                      size="icon-sm"
                      title={t("editSchedule")}
                      type="button"
                      variant="ghost"
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </TabsContent>
      </Tabs>
      <DialogFooter className="gap-2">
        <Button onClick={() => setTarget(null)} type="button" variant="outline">
          {t("close")}
        </Button>
        {view === "schedules" ? (
          <Button
            disabled={schedules === null}
            onClick={() => setEditing("new")}
            type="button"
          >
            <Plus className="size-4" />
            {t("newSchedule")}
          </Button>
        ) : null}
      </DialogFooter>
    </div>
  );
};

const ScheduleForm = ({
  botId,
  hostId,
  onDone,
  schedule,
}: {
  botId: string;
  hostId: string;
  onDone: () => void;
  schedule: BotSchedule | null;
}) => {
  const t = useTranslations("bots");
  const errorText = useErrorText();
  const failureText = useFailureText();
  const weekdays = useWeekdayNames();
  const formatTime = useFormatTime();
  const [draft, setDraft] = useState<Draft>(() => draftOf(schedule));
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const { kind, spec } = timingOf(draft);
  const invalid = asErrorCode(
    validateBotSchedule({ kind, spec, timezone: draft.timezone.trim() }),
  );
  const preview = useMemo(
    () =>
      invalid
        ? []
        : nextBotScheduleRuns(
            {
              kind,
              spec,
              createdAt: schedule?.createdAt ?? new Date().toISOString(),
              timezone: draft.timezone.trim(),
            },
            new Date(),
            PREVIEW_COUNT,
          ),
    [invalid, kind, spec, draft.timezone, schedule?.createdAt],
  );
  const promptMissing = draft.prompt.trim().length === 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (invalid || promptMissing || busy) return;
    setBusy("save");
    setError(null);
    const fields = {
      kind,
      spec,
      missedPolicy: draft.missedPolicy,
      prompt: draft.prompt.trim(),
      timezone: draft.timezone.trim(),
    };
    try {
      if (schedule) {
        await apiClient.updateBotSchedule(
          {
            ...changedFields(schedule, fields),
            expectedUpdatedAt: schedule.updatedAt,
            id: schedule.id,
          },
          { hostId },
        );
      } else {
        await apiClient.createBotSchedule({ ...fields, botId }, { hostId });
      }
      onDone();
    } catch (cause) {
      setError(failureText(cause) || t("unableToSaveSchedule"));
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!schedule || busy) return;
    setBusy("delete");
    try {
      await apiClient.removeBotSchedule({ id: schedule.id }, { hostId });
      onDone();
    } catch (cause) {
      toast.error(t("unableToDeleteSchedule"), {
        description: failureText(cause),
      });
      setBusy(null);
    }
  };

  const showTime = ["daily", "weekdays", "weekly"].includes(draft.preset);
  const presetLabel = (preset: Preset) =>
    ({
      cron: t("presetCron"),
      daily: t("presetDaily"),
      hourly: t("presetHourly"),
      interval: t("presetInterval"),
      once: t("presetOnce"),
      weekdays: t("presetWeekdays"),
      weekly: t("presetWeekly"),
    })[preset];

  return (
    <form className="space-y-6" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle className="text-base leading-6">
          {schedule ? t("editSchedule") : t("newSchedule")}
        </DialogTitle>
      </DialogHeader>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor="schedule-preset">{t("scheduleWhen")}</Label>
          <Select
            onValueChange={(value) => set("preset", value as Preset)}
            value={draft.preset}
          >
            <SelectTrigger className="w-full" id="schedule-preset">
              <SelectValue>{presetLabel(draft.preset)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {PRESETS.map((preset) => (
                <SelectItem key={preset} value={preset}>
                  {presetLabel(preset)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {draft.preset === "weekly" ? (
          <div className="space-y-2">
            <Label htmlFor="schedule-day">{t("scheduleDay")}</Label>
            <Select
              onValueChange={(value) => set("weekday", Number(value))}
              value={String(draft.weekday)}
            >
              <SelectTrigger className="w-full" id="schedule-day">
                <SelectValue>{weekdays[draft.weekday]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {weekdays.map((day, index) => (
                  <SelectItem key={day} value={String(index)}>
                    {day}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {showTime ? (
          <div className="space-y-2">
            <Label htmlFor="schedule-time">{t("scheduleAt")}</Label>
            <Input
              id="schedule-time"
              onChange={(event) => set("time", event.target.value)}
              required
              type="time"
              value={draft.time}
            />
          </div>
        ) : null}
        {draft.preset === "interval" ? (
          <div className="space-y-2">
            <Label htmlFor="schedule-minutes">{t("scheduleMinutes")}</Label>
            <Input
              id="schedule-minutes"
              inputMode="numeric"
              min={5}
              onChange={(event) => set("minutes", event.target.value)}
              type="number"
              value={draft.minutes}
            />
          </div>
        ) : null}
        {draft.preset === "once" ? (
          <div className="space-y-2">
            <Label htmlFor="schedule-once">{t("scheduleOnceAt")}</Label>
            <Input
              id="schedule-once"
              onChange={(event) => set("onceAt", event.target.value)}
              type="datetime-local"
              value={draft.onceAt}
            />
          </div>
        ) : null}
        {draft.preset === "cron" ? (
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="schedule-cron">{t("scheduleCron")}</Label>
            <Input
              className="font-mono"
              id="schedule-cron"
              onChange={(event) => set("cron", event.target.value)}
              placeholder="0 9 * * 1-5"
              value={draft.cron}
            />
            <p className="text-muted-foreground text-xs">
              {t("scheduleCronHint")}
            </p>
          </div>
        ) : null}
        {draft.preset !== "once" && draft.preset !== "interval" ? (
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="schedule-timezone">{t("scheduleTimezone")}</Label>
            <Input
              id="schedule-timezone"
              list="schedule-timezones"
              onChange={(event) => set("timezone", event.target.value)}
              value={draft.timezone}
            />
            <TimezoneList id="schedule-timezones" />
          </div>
        ) : null}
      </div>

      {invalid ? (
        <p className="text-destructive text-sm" role="alert">
          {errorText(invalid)}
        </p>
      ) : (
        <div className="space-y-1">
          <p className="font-medium text-sm">{t("nextRuns")}</p>
          <ul className="space-y-0.5 text-muted-foreground text-sm">
            {preview.map((date) => (
              <li key={date.toISOString()}>
                {formatTime(date, draft.timezone.trim())}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="schedule-prompt">{t("schedulePrompt")}</Label>
        <Textarea
          className="min-h-28"
          id="schedule-prompt"
          maxLength={PROMPT_MAX_CHARS}
          onChange={(event) => set("prompt", event.target.value)}
          placeholder={t("schedulePromptPlaceholder")}
          value={draft.prompt}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="schedule-missed">{t("scheduleMissed")}</Label>
        <Select
          onValueChange={(value) =>
            set("missedPolicy", value as Draft["missedPolicy"])
          }
          value={draft.missedPolicy}
        >
          <SelectTrigger className="w-full" id="schedule-missed">
            <SelectValue>
              {draft.missedPolicy === "skip"
                ? t("missedSkip")
                : t("missedRunOnce")}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="run-once">{t("missedRunOnce")}</SelectItem>
            <SelectItem value="skip">{t("missedSkip")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}

      <DialogFooter className="gap-2 sm:justify-between">
        {schedule ? (
          <Button
            disabled={busy !== null}
            onClick={() => void remove()}
            type="button"
            variant="destructive"
          >
            {busy === "delete" ? <Spinner className="size-4" /> : null}
            {t("deleteSchedule")}
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button
            disabled={busy !== null}
            onClick={onDone}
            type="button"
            variant="outline"
          >
            {t("cancel")}
          </Button>
          <Button
            disabled={busy !== null || Boolean(invalid) || promptMissing}
            type="submit"
          >
            {busy === "save" ? <Spinner className="size-4" /> : null}
            {busy === "save" ? t("saving") : t("save")}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
};

/** The IANA timezones this runtime knows, as suggestions. */
const TimezoneList = ({ id }: { id: string }) => {
  const zones = useMemo(() => {
    try {
      return Intl.supportedValuesOf("timeZone");
    } catch {
      return [];
    }
  }, []);
  return (
    <datalist id={id}>
      {zones.map((zone) => (
        <option key={zone} value={zone} />
      ))}
    </datalist>
  );
};
