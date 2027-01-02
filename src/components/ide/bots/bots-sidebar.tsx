import { Inbox } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { ChatStatusIndicator } from "../chat-status-indicator";
import { useProjectActivity } from "../header/use-project-activity";
import { SIDEBAR_COLUMN_CLASS_NAME } from "../workspace/constants";
import { WorkspaceActions } from "../workspace/workspace-actions";
import { BotDialog } from "./bot-dialog";
import { BotAvatar, BotPlus } from "./bot-icon";
import { showBotResults, showCreateBot, useBotsView } from "./bots-view";
import { nextRunOf } from "./schedule-timing";
import { useSchedulesStore } from "./schedules-store";
import { useUnreadResults } from "./use-unread-results";

const SELECTED_CLASS_NAME =
  "bg-surface-200 hover:bg-surface-200 dark:bg-surface-800 dark:hover:bg-surface-800";

const rowClassName = (selected: boolean) =>
  cn(
    "h-auto w-full justify-start gap-3 px-2 py-2 text-start font-normal text-foreground",
    selected
      ? SELECTED_CLASS_NAME
      : "hover:bg-surface-200/60 dark:hover:bg-surface-800/60",
  );

/** Every bot with when it works next, and the way to all their results. */
export function BotsSidebar({
  bots,
  project,
}: {
  bots: ProjectConfig[];
  /** The bot whose chat is on screen; null while results are. */
  project: ProjectConfig | null;
}) {
  const locale = useLocale();
  const t = useTranslations("bots");
  const schedulesT = useTranslations("schedules");
  const workspaceT = useTranslations("workspace");
  const activity = useProjectActivity();
  const schedules = useSchedulesStore((s) => s.byProject);
  const { botId, creating } = useBotsView();
  const [editing, setEditing] = useState<string | null>(null);
  const unread = useUnreadResults(bots.map(({ id }) => id)).length;

  const selected =
    creating && !project
      ? "create"
      : botId === null || !bots.some(({ id }) => id === botId)
        ? "all"
        : (project?.id ?? botId);

  const edited = bots.find(({ id }) => id === editing);

  const whenOf = (id: string) => {
    const own = schedules[id];
    if (!own) return null;
    const next = nextRunOf(own, locale);
    if (next) return schedulesT("next", { time: next });
    return own.some(({ enabled }) => !enabled)
      ? schedulesT("paused")
      : t("whenAsked");
  };

  return (
    <aside className={SIDEBAR_COLUMN_CLASS_NAME}>
      <div className="shrink-0 p-2 pb-0.5">
        <Button
          aria-current={selected === "create" ? "page" : undefined}
          className={cn(
            "w-full justify-start gap-3 px-2",
            selected === "create"
              ? SELECTED_CLASS_NAME
              : "text-muted-foreground",
          )}
          onClick={showCreateBot}
          variant="ghost"
        >
          <BotPlus className="ml-2.5" />
          {t("new")}
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <nav aria-label={workspaceT("bots")} className="space-y-0.5 px-2">
          <Button
            aria-current={selected === "all" ? "page" : undefined}
            className={rowClassName(selected === "all")}
            onClick={() => showBotResults(null)}
            variant="ghost"
          >
            <Inbox className="ml-2.5 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-sm">
              {t("allResults")}
            </span>
            {unread ? (
              <span
                className="text-muted-foreground text-xs tabular-nums"
                title={schedulesT("unread")}
              >
                {unread}
              </span>
            ) : null}
          </Button>
          <div className="mx-2 my-2! border-t" />
          {bots.map((bot) => (
            <Button
              aria-current={selected === bot.id ? "page" : undefined}
              className={rowClassName(selected === bot.id)}
              key={bot.id}
              onClick={() => showBotResults(bot.id)}
              onDoubleClick={() => setEditing(bot.id)}
              variant="ghost"
            >
              <BotAvatar bot={bot} className="size-9" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{bot.name}</span>
                <span className="block truncate text-muted-foreground text-xs empty:hidden">
                  {whenOf(bot.id)}
                </span>
              </span>
              <ChatStatusIndicator
                awaiting={activity.awaitingAnswer.has(bot.id)}
                completed={activity.completed.has(bot.id)}
                running={activity.running.has(bot.id)}
                titleGenerating={false}
              />
            </Button>
          ))}
        </nav>
      </ScrollArea>
      <WorkspaceActions className="m-2 self-start" />
      {edited ? (
        <BotDialog
          key={edited.id}
          onClose={() => setEditing(null)}
          project={edited}
        />
      ) : null}
    </aside>
  );
}
