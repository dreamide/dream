// One Bot's run history: every run of its schedules and every time one did
// not run, newest first, with how it went, how long it took and why it was
// skipped. A run opens its run chat; a pinned run is kept however many come
// after it. Shown in the Schedules dialog (bot-schedules-dialog.tsx).
import { MessageSquare, Pin } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import type { BotRun } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { useBots } from "./bot-catalog";
import { botSchedulesKey, useBotSchedulesState } from "./bot-schedules-state";

/** How often a list with a run going is read again. */
const LIVE_REFRESH_MS = 5_000;

const LIVE = new Set(["queued", "running", "waiting"]);

const STATUSES = [
  "queued",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "skipped",
  "missed",
] as const;
type RunStatus = (typeof STATUSES)[number];

const STATUS_VARIANT: Record<
  RunStatus,
  "default" | "secondary" | "destructive" | "outline"
> = {
  cancelled: "outline",
  completed: "secondary",
  failed: "destructive",
  interrupted: "destructive",
  missed: "outline",
  queued: "outline",
  running: "default",
  skipped: "outline",
  waiting: "default",
};

const asStatus = (value: string): RunStatus | null =>
  STATUSES.find((status) => status === value) ?? null;

const useStatusText = () => {
  const t = useTranslations("bots");
  return (status: RunStatus) =>
    ({
      cancelled: t("runCancelled"),
      completed: t("runCompleted"),
      failed: t("runFailed"),
      interrupted: t("runInterrupted"),
      missed: t("runMissed"),
      queued: t("runQueued"),
      running: t("runRunning"),
      skipped: t("runSkipped"),
      waiting: t("runWaiting"),
    })[status];
};

/** Why a run did not start, in words; a run's own error as it is. */
const useReasonText = () => {
  const t = useTranslations("bots");
  return (reason: string) =>
    ({
      "bot-limit": t("errorBotLimit"),
      missed: t("reasonMissed"),
      overlap: t("errorOverlap"),
      "schedule-limit": t("errorScheduleLimit"),
    })[reason] ?? reason;
};

const useFormatting = () => {
  const locale = useLocale();
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      month: "short",
      weekday: "short",
    }).format(new Date(iso));
  const duration = (from: string, to: string) => {
    const seconds = Math.max(0, (Date.parse(to) - Date.parse(from)) / 1000);
    const [value, unit] =
      seconds < 60
        ? [Math.round(seconds), "second"]
        : seconds < 3600
          ? [Math.round(seconds / 60), "minute"]
          : [Math.round((seconds / 3600) * 10) / 10, "hour"];
    return new Intl.NumberFormat(locale, {
      style: "unit",
      unit,
      unitDisplay: "short",
    }).format(value);
  };
  return { duration, time };
};

export const BotHistoryView = ({
  botId,
  hostId,
}: {
  botId: string;
  hostId: string;
}) => {
  const t = useTranslations("bots");
  const version = useBotSchedulesState(
    (state) => state.versions[botSchedulesKey(hostId, botId)] ?? 0,
  );
  const setTarget = useBotSchedulesState((state) => state.setTarget);
  const showBot = useIdeStore((state) => state.showBot);
  const setActiveChatId = useIdeStore((state) => state.setActiveChatId);
  const projectId = useBots().find(
    (bot) => bot.hostId === hostId && bot.id === botId,
  )?.projectId;
  const [runs, setRuns] = useState<BotRun[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const statusText = useStatusText();
  const reasonText = useReasonText();
  const format = useFormatting();

  // Each read and each change takes a number; an answer older than the
  // latest change is dropped, so a slow read never undoes a pin.
  const latest = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` and `reload` ask for a fresh list.
  useEffect(() => {
    const mine = ++latest.current;
    let timer: number | undefined;
    apiClient
      .listBotRuns({ botId }, { hostId })
      .then(({ runs: list }) => {
        if (mine !== latest.current) return;
        setRuns(list);
        setLoadError(null);
        // A run ending sends no Bot event: while one is going, look again
        // once this read is done.
        if (list.some((run) => LIVE.has(run.status))) {
          timer = window.setTimeout(
            () => setReload((value) => value + 1),
            LIVE_REFRESH_MS,
          );
        }
      })
      .catch((error) => {
        if (mine === latest.current)
          setLoadError(getApiErrorMessage(error, ""));
      });
    return () => {
      latest.current += 1;
      window.clearTimeout(timer);
    };
  }, [botId, hostId, version, reload]);

  const pin = async (run: BotRun) => {
    setBusyId(run.id);
    try {
      const { run: changed } = await apiClient.pinBotRun(
        { id: run.id, pinned: !run.pinned },
        { hostId },
      );
      latest.current += 1;
      setRuns(
        (current) =>
          current?.map((item) => (item.id === changed.id ? changed : item)) ??
          null,
      );
    } catch (error) {
      toast.error(t("unableToPinRun"), {
        description: getApiErrorMessage(error, ""),
      });
    } finally {
      setBusyId(null);
    }
  };

  // Shows the Bot with the run chat open, or says why not; the dialog
  // closes only once the chat is shown.
  const open = async (run: BotRun) => {
    const chatId = run.chatId;
    if (!projectId || !chatId) return;
    const exists = () =>
      useIdeStore
        .getState()
        .chats.some((chat) => chat.id === chatId && !chat.deletedAt);
    if (!(await showBot(projectId))) {
      toast.error(t("unableToShow"));
      return;
    }
    if (!exists()) {
      toast.error(t("runChatGone"));
      return;
    }
    setActiveChatId(projectId, chatId);
    const shown = useIdeStore
      .getState()
      .projects.find((project) => project.id === projectId)?.ui.activeChatId;
    if (shown !== chatId) {
      toast.error(t("runChatGone"));
      return;
    }
    setTarget(null);
  };

  if (loadError) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {t("unableToLoadRuns")} {loadError}
      </p>
    );
  }
  if (runs === null) {
    return (
      <div className="flex justify-center py-6">
        <Spinner className="size-5" />
      </div>
    );
  }
  if (runs.length === 0) {
    return (
      <p className="py-6 text-center text-muted-foreground text-sm">
        {t("noRuns")}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {runs.map((run) => {
          const status = asStatus(run.status);
          const describedBy = `bot-run-${run.id}`;
          return (
            <li
              className="flex items-start gap-3 rounded-lg border p-3"
              key={run.id}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={status ? STATUS_VARIANT[status] : "outline"}>
                    {status ? statusText(status) : run.status}
                  </Badge>
                  {run.trigger === "manual" ? (
                    <Badge variant="outline">{t("runNow")}</Badge>
                  ) : null}
                  <span className="text-muted-foreground text-xs">
                    {format.time(run.scheduledFor ?? run.firedAt)}
                    {run.finishedAt
                      ? ` · ${t("runTook", { duration: format.duration(run.firedAt, run.finishedAt) })}`
                      : ""}
                  </span>
                </div>
                <p className="line-clamp-2 text-sm" id={describedBy}>
                  {run.title ?? t("scheduledRun")}
                </p>
                {run.reason ? (
                  <p className="line-clamp-3 text-muted-foreground text-xs">
                    {reasonText(run.reason)}
                  </p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {run.chatId ? (
                  <Button
                    aria-describedby={describedBy}
                    aria-label={t("openRunChat")}
                    disabled={!projectId}
                    onClick={() => void open(run)}
                    size="icon-sm"
                    title={t("openRunChat")}
                    type="button"
                    variant="ghost"
                  >
                    <MessageSquare className="size-3.5" />
                  </Button>
                ) : null}
                <Button
                  aria-describedby={describedBy}
                  aria-label={t("pinRun")}
                  aria-pressed={run.pinned}
                  className={run.pinned ? "text-foreground" : undefined}
                  disabled={busyId === run.id}
                  onClick={() => void pin(run)}
                  size="icon-sm"
                  title={run.pinned ? t("unpinRun") : t("pinRun")}
                  type="button"
                  variant="ghost"
                >
                  <Pin
                    className="size-3.5"
                    fill={run.pinned ? "currentColor" : "none"}
                  />
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="text-muted-foreground text-xs">{t("runsKept")}</p>
    </div>
  );
};
