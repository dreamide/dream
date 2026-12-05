// One Bot's schedules, on its profile's Schedules tab: when it works on its
// own, what it does then, and Run now. What its runs came to is on its
// Activity tab (bot-activity.tsx). The times shown and previewed follow the
// same rules the Host fires by (electron/shared/bot-schedule-times.js).
import { Ellipsis, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { Textarea } from "@/components/ui/textarea";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import type { BotSchedule } from "@/types/ide";
import {
  nextBotScheduleRuns,
  validateBotSchedule,
} from "../../../../electron/shared/bot-schedule-times.js";
import { AppShellPlaceholder } from "../ide-helpers";
import type { HostBot } from "./bot-catalog";
import { BotPanelHeaderActions } from "./bot-panel-frame";
import {
  changedFields,
  type Draft,
  draftOf,
  PRESETS,
  type Preset,
  readPreset,
  timingOf,
} from "./bot-schedule-draft";
import {
  useBotSchedulesState,
  useBotSchedulesVersion,
} from "./bot-schedules-state";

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

export const BotSchedulesTab = ({
  active,
  bot,
}: {
  /** Whether it is on screen; it is read only then. */
  active: boolean;
  bot: HostBot;
}) => {
  const [editing, setEditing] = useState<BotSchedule | "new" | null>(null);
  return (
    <>
      <SchedulesView
        active={active}
        botId={bot.id}
        hostId={bot.hostId}
        onEdit={setEditing}
      />
      <Dialog
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        open={editing !== null}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl sm:p-8">
          {editing ? (
            <ScheduleForm
              botId={bot.id}
              hostId={bot.hostId}
              key={editing === "new" ? "new" : editing.id}
              onCancel={() => setEditing(null)}
              onSaved={() => {
                setEditing(null);
                useBotSchedulesState.getState().changed(bot.hostId, bot.id);
              }}
              schedule={editing === "new" ? null : editing}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
};

const SchedulesView = ({
  active,
  botId,
  hostId,
  onEdit,
}: {
  active: boolean;
  botId: string;
  hostId: string;
  onEdit: (schedule: BotSchedule | "new") => void;
}) => {
  const t = useTranslations("bots");
  const commonT = useTranslations("common");
  const version = useBotSchedulesVersion(hostId, botId);
  const [schedules, setSchedules] = useState<BotSchedule[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<BotSchedule | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const summary = useSummary();
  const formatTime = useFormatTime();
  const failureText = useFailureText();

  // Read while on screen; off screen, again when it comes back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` asks for a fresh list.
  useEffect(() => {
    if (!active) return;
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
  }, [active, botId, hostId, version]);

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

  const confirmDelete = async () => {
    if (!deleting || deletingBusy) return;
    setDeletingBusy(true);
    try {
      await apiClient.removeBotSchedule({ id: deleting.id }, { hostId });
      setDeleting(null);
      refresh();
    } catch (cause) {
      toast.error(t("unableToDeleteSchedule"), {
        description: failureText(cause),
      });
    } finally {
      setDeletingBusy(false);
    }
  };

  return (
    <div className="flex flex-1 flex-col space-y-4">
      <BotPanelHeaderActions>
        <Button
          className="shrink-0"
          onClick={() => onEdit("new")}
          size="sm"
          type="button"
          variant="outline"
        >
          <Plus className="size-4" />
          {t("newSchedule")}
        </Button>
      </BotPanelHeaderActions>
      {loadError ? (
        <p className="text-destructive text-sm" role="alert">
          {t("unableToLoadSchedules")} {loadError}
        </p>
      ) : null}
      {schedules === null && !loadError ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="size-5" />
        </div>
      ) : null}
      {schedules?.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <AppShellPlaceholder message={t("noSchedules")} />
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
                        time: formatTime(schedule.nextRunAt, schedule.timezone),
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
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        aria-describedby={`schedule-${schedule.id}`}
                        aria-label={t("scheduleActions")}
                        className="text-muted-foreground hover:text-foreground"
                        disabled={busyId === schedule.id}
                        size="icon-sm"
                        title={t("scheduleActions")}
                        type="button"
                        variant="ghost"
                      />
                    }
                  >
                    <Ellipsis className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-40">
                    <DropdownMenuItem onClick={() => void runNow(schedule)}>
                      <Play className="size-4" />
                      {t("runNow")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => onEdit(schedule)}>
                      <Pencil className="size-4" />
                      {t("editScheduleEllipsis")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => setDeleting(schedule)}
                      variant="destructive"
                    >
                      <Trash2 className="size-4" />
                      {commonT("delete")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <AlertDialog
        onOpenChange={(open) => {
          if (!open && !deletingBusy) setDeleting(null);
        }}
        open={deleting !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteSchedule")}</AlertDialogTitle>
            {deleting ? (
              <AlertDialogDescription>
                {summary(deleting)}
              </AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingBusy}>
              {commonT("cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={deletingBusy}
              onClick={() => void confirmDelete()}
              variant="destructive"
            >
              {deletingBusy ? <Spinner className="size-4" /> : null}
              {commonT("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

const ScheduleForm = ({
  botId,
  hostId,
  onCancel,
  onSaved,
  schedule,
}: {
  botId: string;
  hostId: string;
  onCancel: () => void;
  onSaved: () => void;
  schedule: BotSchedule | null;
}) => {
  const t = useTranslations("bots");
  const errorText = useErrorText();
  const failureText = useFailureText();
  const weekdays = useWeekdayNames();
  const formatTime = useFormatTime();
  const [draft, setDraft] = useState<Draft>(() => draftOf(schedule));
  const [busy, setBusy] = useState(false);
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
    setBusy(true);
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
      onSaved();
    } catch (cause) {
      setError(failureText(cause) || t("unableToSaveSchedule"));
      setBusy(false);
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

      <DialogFooter>
        <Button
          disabled={busy}
          onClick={onCancel}
          type="button"
          variant="ghost"
        >
          {t("cancel")}
        </Button>
        <Button
          disabled={busy || Boolean(invalid) || promptMissing}
          type="submit"
        >
          {busy ? <Spinner className="size-4" /> : null}
          {busy ? t("saving") : t("save")}
        </Button>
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
