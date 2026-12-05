// The Bots view's left sidebar (GLOSSARY.md, Bot): the roster of every Bot
// on every Host, each with what it is doing, when it last worked and what
// it has told the user. Choosing one shows its conversation beside it.
import {
  CheckCheck,
  Ellipsis,
  MessageSquarePlus,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { memo, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SearchInput } from "@/components/ui/search-input";
import { StatusDot } from "@/components/ui/status-dot";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { cn } from "@/lib/utils";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { formatLastActiveTime } from "../activity-time";
import { useProjectActivity } from "../header/use-project-activity";
import { useIdeStore } from "../ide-store";
import { useHostChoices } from "../ssh/use-host-choices";
import { SIDEBAR_COLUMN_CLASS_NAME } from "../workspace/constants";
import { type HostBot, useBots } from "./bot-catalog";
import { BotDeleteDialog } from "./bot-delete-dialog";
import { showCreateBotDialog } from "./bot-dialog-state";
import {
  botInboxKey,
  markBotNotificationsRead,
  useBotInbox,
} from "./bot-inbox";
import { useShowBotProfile } from "./bot-panels";
import { useBotStatuses } from "./bot-status";
import { BotStatusAvatar, useBotStatusLabel } from "./bot-status-avatar";

/** The current instant, renewed each minute for relative times. */
const useMinuteClock = () => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
};

/** A Bot's unread count, as a small badge, or nothing. */
export const BotUnreadBadge = ({
  count,
  label,
}: {
  count: number;
  label: string;
}) =>
  count > 0 ? (
    <span
      className="min-w-5 shrink-0 rounded-full bg-primary px-1.5 text-center font-medium text-[11px] text-primary-foreground leading-5"
      title={label}
    >
      <span aria-hidden>{count > 99 ? "99+" : count}</span>
      <span className="sr-only">{label}</span>
    </span>
  ) : null;

/** Each Bot Project's latest live chat, the one it last worked in. */
const latestChatByProject = (chats: ChatConfig[]) => {
  const latest = new Map<string, ChatConfig>();
  for (const chat of chats) {
    if (chat.deletedAt !== null) continue;
    const held = latest.get(chat.projectId);
    if (!held || chat.updatedAt > held.updatedAt) {
      latest.set(chat.projectId, chat);
    }
  }
  return latest;
};

/** Shows a Bot, with a toast when its Host cannot be reached. */
const useShowBot = () => {
  const t = useTranslations("bots");
  const showBot = useIdeStore((state) => state.showBot);
  return async (bot: HostBot) => {
    const shown = await showBot(bot.projectId);
    if (!shown) toast.error(t("unableToShow"));
    return shown;
  };
};

/**
 * What can be done to a Bot from its row: start a chat with it, edit it
 * (its profile's Settings), mark what it told its user read, delete it.
 */
const BotRowMenuItems = ({
  bot,
  onDelete,
  unreadCount,
}: {
  bot: HostBot;
  onDelete: () => void;
  unreadCount: number;
}) => {
  const t = useTranslations("bots");
  const workspaceT = useTranslations("workspace");
  const showBot = useShowBot();
  const showProfile = useShowBotProfile();
  return (
    <>
      <DropdownMenuItem
        onClick={() => {
          void showBot(bot).then((shown) => {
            if (shown) useIdeStore.getState().addChat(bot.projectId);
          });
        }}
      >
        <MessageSquarePlus className="size-4" />
        {workspaceT("newChat")}
      </DropdownMenuItem>
      <DropdownMenuItem
        onClick={() => showProfile(bot.hostId, bot.id, "settings")}
      >
        <Pencil className="size-4" />
        {t("editBot")}
      </DropdownMenuItem>
      {unreadCount > 0 ? (
        <DropdownMenuItem
          onClick={() => {
            void markBotNotificationsRead(bot.hostId, bot.id).catch(() => {
              toast.error(t("unableToMarkRead"));
            });
          }}
        >
          <CheckCheck className="size-4" />
          {t("markAllRead")}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={onDelete} variant="destructive">
        <Trash2 className="size-4" />
        {t("deleteEllipsis")}
      </DropdownMenuItem>
    </>
  );
};

export interface BotsSidebarProps {
  /** The Bot's Project on screen; its Bot is the selected one. */
  project: ProjectConfig;
  /**
   * Whether the sidebar is on screen and usable. Its menus render outside
   * it, so they close when it is hidden or Settings covers it.
   */
  shown: boolean;
}

/**
 * The Bots view's left sidebar, a floating panel like the Chats view's.
 * Bots keep their order (oldest first), so the roster does not move while
 * they work. It belongs to the shell rather than to one Bot's workspace, so
 * switching Bots keeps its search and scroll position.
 */
const BotsSidebarImpl = ({ project, shown }: BotsSidebarProps) => {
  const t = useTranslations("bots");
  const panelsT = useTranslations("panels");
  const locale = useLocale();
  const relativeTimeFormatter = useMemo(
    () =>
      new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" }),
    [locale],
  );
  const bots = useBots();
  const statuses = useBotStatuses(bots);
  const statusLabel = useBotStatusLabel();
  const unread = useBotInbox((state) => state.unread);
  // Bots whose chat finished a turn the user has not seen, as the view
  // switcher's Bots dot counts them.
  const { completed: finishedProjectIds } = useProjectActivity();
  const chats = useIdeStore((state) => state.chats);
  const hostChoices = useHostChoices();
  const showBot = useShowBot();
  const now = useMinuteClock();

  const [searchQuery, setSearchQuery] = useState("");
  const [menuBotKey, setMenuBotKey] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<HostBot | null>(null);

  useEffect(() => {
    if (!shown) setMenuBotKey(null);
  }, [shown]);

  const latestChats = useMemo(() => latestChatByProject(chats), [chats]);
  const hostLabels = useMemo(
    () => new Map(hostChoices.map((host) => [host.id, host.label])),
    [hostChoices],
  );
  const query = searchQuery.trim().toLocaleLowerCase();
  const listed = query
    ? bots.filter((bot) => bot.name.toLocaleLowerCase().includes(query))
    : bots;

  return (
    <nav
      aria-label={t("bots")}
      className={SIDEBAR_COLUMN_CLASS_NAME}
      id="bots-sidebar"
    >
      <div className="space-y-2 p-2">
        <Button
          className="w-full justify-start gap-2 px-2"
          onClick={showCreateBotDialog}
          type="button"
          variant="ghost"
        >
          <Plus className="size-4 shrink-0" />
          <span className="truncate">{t("newBot")}</span>
        </Button>
        {bots.length > 0 ? (
          <SearchInput
            clearLabel={panelsT("clearSearch")}
            onValueChange={setSearchQuery}
            placeholder={t("searchBots")}
            value={searchQuery}
          />
        ) : null}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <ul className="space-y-0.5 px-2 pt-1 pb-3">
          {listed.length === 0 ? (
            <li className="px-2 py-6 text-center text-muted-foreground text-sm">
              {query ? t("noMatchingBots") : t("noBots")}
            </li>
          ) : null}
          {listed.map((bot) => {
            const key = `${bot.hostId}:${bot.id}`;
            const selected = bot.projectId === project.id;
            const menuOpen = menuBotKey === key;
            const status = statuses.get(bot.id) ?? "idle";
            const latest = latestChats.get(bot.projectId);
            const unreadCount = unread[botInboxKey(bot.hostId, bot.id)] ?? 0;
            // Shown, its finished turn is on screen. Waiting, working and
            // failed already show on the avatar.
            const finished =
              !selected &&
              status === "idle" &&
              finishedProjectIds.has(bot.projectId);
            const host =
              bot.hostId === LOCAL_HOST_ID
                ? null
                : (hostLabels.get(bot.hostId) ?? bot.hostId);
            // What it is doing, else what it last worked on.
            const detail =
              status === "idle"
                ? latest && latest.id !== bot.homeChatId
                  ? latest.title
                  : null
                : statusLabel(status);
            const activeAt = latest?.updatedAt ?? bot.createdAt;
            return (
              <li
                className={cn(
                  "group relative min-w-0 rounded-md",
                  selected
                    ? "bg-surface-200 dark:bg-surface-800"
                    : "hover:bg-surface-200/60 dark:hover:bg-surface-800/60",
                )}
                key={key}
              >
                <button
                  aria-current={selected ? "page" : undefined}
                  className="flex w-full min-w-0 items-center gap-2.5 rounded-[inherit] px-2 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={(event) => {
                    void showBot(bot);
                    if (event.detail > 0) event.currentTarget.blur();
                  }}
                  type="button"
                >
                  <BotStatusAvatar
                    bot={bot}
                    className="size-8 text-sm"
                    status={status}
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium text-sm leading-5">
                        {bot.name}
                        {host ? (
                          <span className="font-normal text-muted-foreground">
                            {" "}
                            · {host}
                          </span>
                        ) : null}
                      </span>
                      <span
                        className={cn(
                          "shrink-0 text-muted-foreground text-xs",
                          menuOpen
                            ? "opacity-0"
                            : "group-hover:opacity-0 group-focus-within:opacity-0",
                        )}
                      >
                        {formatLastActiveTime(
                          activeAt,
                          relativeTimeFormatter,
                          now,
                        )}
                      </span>
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate text-xs leading-5",
                          status === "waiting"
                            ? "text-amber-600 dark:text-amber-400"
                            : status === "failed"
                              ? "text-destructive"
                              : "text-muted-foreground",
                        )}
                      >
                        {detail ?? " "}
                      </span>
                      {finished ? (
                        <StatusDot
                          aria-label={t("statusFinished")}
                          color="green"
                        />
                      ) : null}
                      <BotUnreadBadge
                        count={unreadCount}
                        label={t("unreadCount", { count: unreadCount })}
                      />
                    </span>
                  </span>
                </button>
                <div
                  className={cn(
                    "absolute top-1.5 right-1 flex",
                    menuOpen
                      ? "opacity-100"
                      : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                  )}
                >
                  <DropdownMenu
                    onOpenChange={(open) => setMenuBotKey(open ? key : null)}
                    open={menuOpen}
                  >
                    <DropdownMenuTrigger
                      render={
                        <Button
                          aria-label={t("botActions", { name: bot.name })}
                          className="size-6 p-0 text-muted-foreground hover:text-foreground"
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        />
                      }
                    >
                      <Ellipsis className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-48">
                      <BotRowMenuItems
                        bot={bot}
                        onDelete={() => setDeleting(bot)}
                        unreadCount={unreadCount}
                      />
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </li>
            );
          })}
        </ul>
      </ScrollArea>
      <BotDeleteDialog bot={deleting} onClose={() => setDeleting(null)} />
    </nav>
  );
};

export const BotsSidebar = memo(BotsSidebarImpl);
BotsSidebar.displayName = "BotsSidebar";
