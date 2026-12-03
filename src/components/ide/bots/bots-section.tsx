// The Bots tab's sidebar section: every Bot this window knows, with its
// status and unread notifications, the one shown marked; choosing one shows
// it, and each has its settings a click away. New Bots start here, and the
// shown Bot's inbox, memory, schedules and run history are below the list.
import {
  Bell,
  Brain,
  CalendarClock,
  History,
  Plus,
  Settings2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StatusDot, type StatusDotColor } from "@/components/ui/status-dot";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { cn } from "@/lib/utils";
import { useIdeStore } from "../ide-store";
import { useHostChoices } from "../ssh/use-host-choices";
import { BotAvatar } from "./bot-avatar";
import { useBots } from "./bot-catalog";
import { showBotSettings, showCreateBotDialog } from "./bot-dialog-state";
import { botInboxKey, showBotInbox, useBotInbox } from "./bot-inbox";
import { showBotSchedules } from "./bot-schedules-state";
import { type BotStatus, useBotStatuses } from "./bot-status";

const STATUS_COLOR: Record<BotStatus, StatusDotColor | null> = {
  away: "gray",
  failed: "red",
  idle: null,
  waiting: "amber",
  working: "blue",
};

/** The status's label, for its dot and the row's description. */
export const useBotStatusLabel = () => {
  const t = useTranslations("bots");
  return (status: BotStatus) =>
    ({
      away: t("statusAway"),
      failed: t("statusFailed"),
      idle: t("statusIdle"),
      waiting: t("statusWaiting"),
      working: t("statusWorking"),
    })[status];
};

export const BotStatusDot = ({ status }: { status: BotStatus }) => {
  const label = useBotStatusLabel()(status);
  const color = STATUS_COLOR[status];
  if (!color) return null;
  return (
    <StatusDot
      aria-label={label}
      color={color}
      pulse={status === "working"}
      title={label}
    />
  );
};

/** A Bot's unread count, as a small badge, or nothing. */
const UnreadBadge = ({ count, label }: { count: number; label: string }) =>
  count > 0 ? (
    <span
      className="min-w-5 shrink-0 rounded-full bg-primary px-1.5 text-center font-medium text-[11px] text-primary-foreground leading-5"
      title={label}
    >
      <span aria-hidden>{count > 99 ? "99+" : count}</span>
      <span className="sr-only">{label}</span>
    </span>
  ) : null;

export const BotsSection = ({
  activeProjectId,
  onSelect,
}: {
  /** The shown Bot's Project. */
  activeProjectId: string;
  onSelect?: () => void;
}) => {
  const t = useTranslations("bots");
  const bots = useBots();
  const statuses = useBotStatuses(bots);
  const hostChoices = useHostChoices();
  const showBot = useIdeStore((state) => state.showBot);
  const openProjectFile = useIdeStore((state) => state.openProjectFile);
  const statusLabel = useBotStatusLabel();
  const unread = useBotInbox((state) => state.unread);
  const activeBot = bots.find((bot) => bot.projectId === activeProjectId);
  const activeUnread = activeBot
    ? (unread[botInboxKey(activeBot.hostId, activeBot.id)] ?? 0)
    : 0;
  const hostLabel = (hostId: string) =>
    hostId === LOCAL_HOST_ID
      ? null
      : (hostChoices.find((host) => host.id === hostId)?.label ?? hostId);

  return (
    <section aria-label={t("bots")} className="space-y-1">
      <div className="flex items-center justify-between gap-2 px-1">
        <p className="font-medium text-muted-foreground text-sm">{t("bots")}</p>
        <Button
          aria-label={t("newBot")}
          className="text-muted-foreground hover:text-foreground"
          onClick={showCreateBotDialog}
          size="icon-sm"
          title={t("newBot")}
          type="button"
          variant="ghost"
        >
          <Plus className="size-4" />
        </Button>
      </div>
      <ul className="space-y-0.5">
        {bots.map((bot) => {
          const active = bot.projectId === activeProjectId;
          const status = statuses.get(bot.id) ?? "idle";
          const host = hostLabel(bot.hostId);
          const unreadCount = unread[botInboxKey(bot.hostId, bot.id)] ?? 0;
          return (
            <li
              className={cn(
                "group relative flex min-w-0 items-center rounded-md border",
                active
                  ? "border-border bg-surface-50 dark:bg-surface-900"
                  : "border-transparent hover:bg-surface-50 dark:hover:bg-surface-900",
              )}
              key={`${bot.hostId}:${bot.id}`}
            >
              <button
                aria-current={active ? "true" : undefined}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  void showBot(bot.projectId).then((shown) => {
                    if (!shown) toast.error(t("unableToShow"));
                    else onSelect?.();
                  });
                }}
                type="button"
              >
                <BotAvatar bot={bot} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">
                    {bot.name}
                    {host ? (
                      <span className="text-muted-foreground"> · {host}</span>
                    ) : null}
                  </span>
                  {status === "idle" ? null : (
                    <span className="truncate text-muted-foreground text-xs">
                      {statusLabel(status)}
                    </span>
                  )}
                </span>
                <UnreadBadge
                  count={unreadCount}
                  label={t("unreadCount", { count: unreadCount })}
                />
                <BotStatusDot status={status} />
              </button>
              <Button
                aria-label={t("settingsFor", { name: bot.name })}
                className="mr-1 size-7 shrink-0 rounded-md p-0 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                onClick={() => showBotSettings(bot.hostId, bot.id)}
                size="icon-sm"
                title={t("settings")}
                type="button"
                variant="ghost"
              >
                <Settings2 className="size-3.5" />
              </Button>
            </li>
          );
        })}
      </ul>
      {activeBot ? (
        <Button
          className="w-full justify-start gap-2 px-2 font-normal text-muted-foreground hover:text-foreground"
          onClick={() => showBotInbox(activeBot.hostId, activeBot.id)}
          size="sm"
          title={t("inboxFor", { name: activeBot.name })}
          type="button"
          variant="ghost"
        >
          <Bell className="size-4" />
          <span className="flex-1 text-left">{t("inbox")}</span>
          <UnreadBadge
            count={activeUnread}
            label={t("unreadCount", { count: activeUnread })}
          />
        </Button>
      ) : null}
      {/* The shown Bot's memory, in the explorer and the file editor. */}
      <Button
        className="w-full justify-start gap-2 px-2 font-normal text-muted-foreground hover:text-foreground"
        onClick={() => {
          openProjectFile(activeProjectId, "memory/MEMORY.md");
          onSelect?.();
        }}
        size="sm"
        title={t("openMemory")}
        type="button"
        variant="ghost"
      >
        <Brain className="size-4" />
        {t("memory")}
      </Button>
      {activeBot ? (
        <Button
          className="w-full justify-start gap-2 px-2 font-normal text-muted-foreground hover:text-foreground"
          onClick={() => showBotSchedules(activeBot.hostId, activeBot.id)}
          size="sm"
          title={t("schedulesFor", { name: activeBot.name })}
          type="button"
          variant="ghost"
        >
          <CalendarClock className="size-4" />
          {t("schedules")}
        </Button>
      ) : null}
      {activeBot ? (
        <Button
          className="w-full justify-start gap-2 px-2 font-normal text-muted-foreground hover:text-foreground"
          onClick={() =>
            showBotSchedules(activeBot.hostId, activeBot.id, "history")
          }
          size="sm"
          title={t("historyFor", { name: activeBot.name })}
          type="button"
          variant="ghost"
        >
          <History className="size-4" />
          {t("history")}
        </Button>
      ) : null}
    </section>
  );
};
