// A Bot's activity, on its profile's Activity tab: one timeline, newest
// first, of its runs (every run of its schedules and every time one did not
// run, with how it went, how long it took and why it was skipped) and of
// what it told its user. What a run told its user is shown on that run; a
// message about no run listed here stands on its own. A run or message
// opens its chat; a pinned run is kept however many come after it.
//
// While it is on screen what it shows is marked read on the Host, so every
// client's unread count goes down; what was unread when it came on screen
// stays marked as new until it leaves.
import { CircleAlert, Pin, ShieldQuestion } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { BotNotification, BotRun } from "@/types/ide";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { AppShellPlaceholder } from "../ide-helpers";
import type { HostBot } from "./bot-catalog";
import {
  describeBotNotification,
  markBotNotificationsRead,
  showBotChat,
  useBotInboxVersion,
  useBotNotificationWords,
} from "./bot-inbox";
import { useBotSchedulesVersion } from "./bot-schedules-state";

/** How often a timeline with a run going is read again. */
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

/** One entry of the timeline: a run with what it said, or a message alone. */
export type BotActivityEntry =
  | { kind: "run"; at: string; run: BotRun; notifications: BotNotification[] }
  | { kind: "notification"; at: string; notification: BotNotification };

/**
 * The timeline of `runs` and `notifications`, newest first. A notification
 * goes with its run when that run is listed, else stands on its own.
 */
export const botActivityOf = (
  runs: readonly BotRun[],
  notifications: readonly BotNotification[],
): BotActivityEntry[] => {
  const byRun = new Map<string, BotNotification[]>();
  const listed = new Set(runs.map((run) => run.id));
  const entries: BotActivityEntry[] = [];
  for (const notification of notifications) {
    const runId = notification.runId;
    if (runId && listed.has(runId)) {
      const held = byRun.get(runId);
      if (held) held.push(notification);
      else byRun.set(runId, [notification]);
    } else {
      entries.push({
        at: notification.createdAt,
        kind: "notification",
        notification,
      });
    }
  }
  for (const run of runs) {
    entries.push({
      at: run.scheduledFor ?? run.firedAt,
      kind: "run",
      notifications: byRun.get(run.id) ?? [],
      run,
    });
  }
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
};

/** A Bot's notifications, read while on screen and marked read as seen. */
const useNotifications = (bot: HostBot, active: boolean) => {
  const { hostId, id: botId } = bot;
  const version = useBotInboxVersion(hostId, botId);
  const [notifications, setNotifications] = useState<BotNotification[] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  // What was unread while this was on screen: still shown as new once read.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const latest = useRef(0);

  // Off screen it is neither read nor marked read: what arrives meanwhile
  // is still unread when it comes back, and new then.
  useEffect(() => {
    if (!active) setFresh(new Set());
  }, [active]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` asks for a fresh list.
  useEffect(() => {
    if (!active) return;
    const mine = ++latest.current;
    apiClient
      .listBotNotifications({ botId }, { hostId })
      .then(({ notifications: list }) => {
        if (mine !== latest.current) return;
        setNotifications(list);
        setError(null);
        const unread = list.filter((item) => item.readAt === null);
        if (unread.length === 0) return;
        setFresh((current) => {
          const next = new Set(current);
          for (const item of unread) next.add(item.id);
          return next;
        });
        // Seen: read for every client of the Host.
        void markBotNotificationsRead(
          hostId,
          botId,
          unread.map((item) => item.id),
        ).catch((caught: unknown) => {
          console.warn("[bots] Unable to mark notifications read.", caught);
        });
      })
      .catch((caught) => {
        if (mine === latest.current) setError(getApiErrorMessage(caught, ""));
      });
    return () => {
      latest.current += 1;
    };
  }, [active, botId, hostId, version]);

  return { error, fresh, notifications };
};

/** A Bot's runs, read while on screen, and again while one is going. */
const useRuns = (bot: HostBot, active: boolean) => {
  const t = useTranslations("bots");
  const { hostId, id: botId } = bot;
  const version = useBotSchedulesVersion(hostId, botId);
  const [runs, setRuns] = useState<BotRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Each read and each change takes a number; an answer older than the
  // latest change is dropped, so a slow read never undoes a pin.
  const latest = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` and `reload` ask for a fresh list.
  useEffect(() => {
    if (!active) return;
    const mine = ++latest.current;
    let timer: number | undefined;
    apiClient
      .listBotRuns({ botId }, { hostId })
      .then(({ runs: list }) => {
        if (mine !== latest.current) return;
        setRuns(list);
        setError(null);
        // A run ending sends no Bot event: while one is going, look again
        // once this read is done.
        if (list.some((run) => LIVE.has(run.status))) {
          timer = window.setTimeout(
            () => setReload((value) => value + 1),
            LIVE_REFRESH_MS,
          );
        }
      })
      .catch((caught) => {
        if (mine === latest.current) setError(getApiErrorMessage(caught, ""));
      });
    return () => {
      latest.current += 1;
      window.clearTimeout(timer);
    };
  }, [active, botId, hostId, version, reload]);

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
    } catch (caught) {
      toast.error(t("unableToPinRun"), {
        description: getApiErrorMessage(caught, ""),
      });
    } finally {
      setBusyId(null);
    }
  };

  return { busyId, error, pin, runs };
};

export const BotActivityTab = ({
  active,
  bot,
}: {
  /** Whether it is on screen; it is read, and kept fresh, only then. */
  active: boolean;
  bot: HostBot;
}) => {
  const t = useTranslations("bots");
  const inbox = useNotifications(bot, active);
  const history = useRuns(bot, active);
  const entries = useMemo(
    () =>
      inbox.notifications && history.runs
        ? botActivityOf(history.runs, inbox.notifications)
        : null,
    [history.runs, inbox.notifications],
  );

  // Shows the Bot with a chat open, or says why not.
  const open = async (chatId: string, gone: string) => {
    const shown = await showBotChat(bot.projectId, chatId);
    if (shown !== "shown")
      toast.error(shown === "unable" ? t("unableToShow") : gone);
  };

  return (
    <div className="flex flex-1 flex-col space-y-3">
      {inbox.error ? (
        <p className="text-destructive text-sm" role="alert">
          {t("unableToLoadInbox")} {inbox.error}
        </p>
      ) : null}
      {history.error ? (
        <p className="text-destructive text-sm" role="alert">
          {t("unableToLoadRuns")} {history.error}
        </p>
      ) : null}
      {inbox.error || history.error ? null : entries === null ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="size-5" />
        </div>
      ) : entries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <AppShellPlaceholder message={t("activityEmpty")} />
        </div>
      ) : (
        <ul className="space-y-1">
          {entries.map((entry) =>
            entry.kind === "run" ? (
              <RunEntry
                busy={history.busyId === entry.run.id}
                fresh={inbox.fresh}
                key={`run:${entry.run.id}`}
                notifications={entry.notifications}
                onOpen={(chatId) => void open(chatId, t("runChatGone"))}
                onPin={() => void history.pin(entry.run)}
                run={entry.run}
              />
            ) : (
              <li
                className={cn(
                  "rounded-md px-2 py-2 transition-colors hover:bg-muted/50",
                  inbox.fresh.has(entry.notification.id) && "bg-primary/5",
                )}
                key={`notification:${entry.notification.id}`}
              >
                <NotificationBody
                  fresh={inbox.fresh.has(entry.notification.id)}
                  notification={entry.notification}
                  onOpen={(chatId) => void open(chatId, t("chatGone"))}
                  showTime
                />
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
};

/**
 * Status indicator matching Dream's dots-and-spinners convention. A green
 * dot means finished and not yet seen, as on a chat's row: a completed run
 * shows one only until its chat is viewed.
 */
const RunStatusIndicator = ({
  label,
  status,
  unseen,
}: {
  label: string;
  status: RunStatus | null;
  /** Its chat has an outcome its user has not seen. */
  unseen: boolean;
}) => {
  if (status === "running" || status === "queued") {
    return (
      <span
        className="flex h-5 w-4 shrink-0 items-center justify-center"
        title={label}
      >
        <Spinner aria-label={label} className="size-3 text-muted-foreground" />
      </span>
    );
  }
  if (status === "completed" && !unseen) {
    // Keeps the titles in line with the rows that have a dot.
    return <span aria-hidden className="h-5 w-4 shrink-0" />;
  }
  const dot =
    status === "waiting"
      ? { color: "amber" as const, pulse: true }
      : status === "completed"
        ? { color: "green" as const, pulse: false }
        : status === "failed" || status === "interrupted"
          ? { color: "red" as const, pulse: false }
          : { color: "neutral" as const, pulse: false };
  return (
    <span
      className="flex h-5 w-4 shrink-0 items-center justify-center"
      title={label}
    >
      <StatusDot aria-label={label} color={dot.color} pulse={dot.pulse} />
    </span>
  );
};

const RunEntry = ({
  busy,
  fresh,
  notifications,
  onOpen,
  onPin,
  run,
}: {
  busy: boolean;
  fresh: ReadonlySet<string>;
  notifications: BotNotification[];
  onOpen: (chatId: string) => void;
  onPin: () => void;
  run: BotRun;
}) => {
  const t = useTranslations("bots");
  const statusText = useStatusText();
  const reasonText = useReasonText();
  const format = useFormatting();
  const status = asStatus(run.status);
  const statusLabel = status ? statusText(status) : run.status;
  const describedBy = `bot-run-${run.id}`;
  const chatId = run.chatId;
  const unseen = useChatTurnOutcomes((state) =>
    Boolean(chatId && state.unread[chatId]),
  );
  const isNew = notifications.some((item) => fresh.has(item.id));
  const title = run.title ?? t("scheduledRun");
  const showStatusWord =
    status !== null &&
    status !== "completed" &&
    status !== "running" &&
    status !== "queued";
  const metaParts = [
    showStatusWord ? statusLabel : null,
    format.time(run.scheduledFor ?? run.firedAt),
    run.finishedAt
      ? t("runTook", { duration: format.duration(run.firedAt, run.finishedAt) })
      : null,
  ].filter(Boolean);
  return (
    <li
      className={cn(
        "group flex items-start gap-2 rounded-md px-2 py-2 transition-colors hover:bg-muted/50",
        isNew && "bg-primary/5",
      )}
    >
      <RunStatusIndicator label={statusLabel} status={status} unseen={unseen} />
      <div className="min-w-0 flex-1 space-y-0.5">
        {chatId ? (
          <button
            className="line-clamp-2 text-left text-sm leading-5 hover:underline"
            id={describedBy}
            onClick={() => onOpen(chatId)}
            title={t("openRunChat")}
            type="button"
          >
            {title}
          </button>
        ) : (
          <p className="line-clamp-2 text-sm leading-5" id={describedBy}>
            {title}
          </p>
        )}
        <p className="text-muted-foreground text-xs">{metaParts.join(" · ")}</p>
        {run.reason ? (
          <p
            className={cn(
              "line-clamp-3 text-xs",
              status === "failed" || status === "interrupted"
                ? "text-destructive"
                : "text-muted-foreground",
            )}
          >
            {reasonText(run.reason)}
          </p>
        ) : null}
        {notifications.map((notification) => (
          <div
            className="mt-2 border-surface-200 border-l-2 ps-3 dark:border-surface-800"
            key={notification.id}
          >
            <NotificationBody
              fresh={fresh.has(notification.id)}
              notification={notification}
              // The run's title already opens the run's chat.
              onOpen={notification.chatId === chatId ? null : onOpen}
              showTime={false}
            />
          </div>
        ))}
      </div>
      <Button
        aria-describedby={describedBy}
        aria-label={t("pinRun")}
        aria-pressed={run.pinned}
        className={cn(
          "shrink-0",
          run.pinned
            ? "text-foreground"
            : "text-muted-foreground opacity-0 focus-visible:opacity-100 group-hover:opacity-100",
        )}
        disabled={busy}
        onClick={onPin}
        size="icon-sm"
        title={run.pinned ? t("unpinRun") : t("pinRun")}
        type="button"
        variant="ghost"
      >
        <Pin className="size-3.5" fill={run.pinned ? "currentColor" : "none"} />
      </Button>
    </li>
  );
};

/** What a notification says: its headline and details, and its chat. */
const NotificationBody = ({
  fresh,
  notification,
  onOpen,
  showTime,
}: {
  fresh: boolean;
  notification: BotNotification;
  /** Opens its chat; none leaves its chat to what it is shown within. */
  onOpen: ((chatId: string) => void) | null;
  /** A notification within its run goes by the run's time. */
  showTime: boolean;
}) => {
  const t = useTranslations("bots");
  const words = useBotNotificationWords();
  const format = useFormatting();
  const { detail, headline } = describeBotNotification(notification, words);
  const Icon =
    notification.kind === "approval"
      ? ShieldQuestion
      : notification.kind === "failed"
        ? CircleAlert
        : null;
  const chatId = onOpen ? notification.chatId : null;
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex items-center gap-2">
        {Icon ? (
          <Icon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0",
              notification.kind === "failed"
                ? "text-destructive"
                : "text-amber-600 dark:text-amber-400",
            )}
          />
        ) : notification.urgency === "high" ? (
          <StatusDot aria-label={t("urgent")} color="red" pulse />
        ) : fresh ? (
          <StatusDot aria-label={t("new")} color="blue" pulse={false} />
        ) : null}
        <span className="font-medium text-sm">{headline}</span>
      </div>
      {detail ? (
        <p className="whitespace-pre-wrap break-words text-muted-foreground text-sm">
          {detail}
        </p>
      ) : null}
      {showTime || chatId ? (
        <div className="flex items-center gap-2 text-muted-foreground text-xs">
          {showTime ? (
            <time dateTime={notification.createdAt}>
              {format.time(notification.createdAt)}
            </time>
          ) : null}
          {chatId ? (
            <Button
              className="h-auto px-1 py-0 text-xs"
              onClick={() => onOpen?.(chatId)}
              size="sm"
              type="button"
              variant="link"
            >
              {t("openChat")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
