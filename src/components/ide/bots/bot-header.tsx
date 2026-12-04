// The top of a Bot's conversation in the Bots view: who it is and what it
// is doing, the chat on screen when it is not the Bot's home chat, its
// other chats, and its inbox, schedules and settings a click away.
import {
  Archive,
  Bell,
  CalendarClock,
  ChevronRight,
  Ellipsis,
  MessagesSquare,
  SquarePen,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { ProjectConfig } from "@/types/ide";
import { formatLastActiveTime } from "../activity-time";
import {
  isChatRunning,
  isChatWaitingOnUser,
  selectChatActivity,
} from "../chat-activity";
import { ChatStatusIndicator } from "../chat-status-indicator";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { byPinnedThenRecent } from "../ide-state";
import { useIdeStore } from "../ide-store";
import { useHostChoices } from "../ssh/use-host-choices";
import { useBotOfProject } from "./bot-catalog";
import { botInboxKey, showBotInbox, useBotInbox } from "./bot-inbox";
import { showBotSchedules } from "./bot-schedules-state";
import { useBotStatuses } from "./bot-status";
import { BotStatusAvatar, useBotStatusLabel } from "./bot-status-avatar";
import { BotActionsMenuItems, BotUnreadBadge } from "./bots-sidebar";

/** How many of a Bot's other chats the Chats menu lists. */
const LISTED_CHATS = 20;

export const BotHeader = ({ project }: { project: ProjectConfig }) => {
  const t = useTranslations("bots");
  const projectsT = useTranslations("projects");
  const workspaceT = useTranslations("workspace");
  const locale = useLocale();
  const relativeTimeFormatter = useMemo(
    () =>
      new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" }),
    [locale],
  );
  const bot = useBotOfProject(project.id);
  const bots = useMemo(() => (bot ? [bot] : []), [bot]);
  const statuses = useBotStatuses(bots);
  const status = (bot && statuses.get(bot.id)) || "idle";
  const statusLabel = useBotStatusLabel();
  const activeChatId = useIdeStore(
    (s) =>
      s.projects.find((item) => item.id === project.id)?.ui.activeChatId ??
      null,
  );
  const chats = useIdeStore(
    useShallow((s) =>
      s.chats.filter(
        (chat) => chat.projectId === project.id && chat.deletedAt === null,
      ),
    ),
  );
  const setActiveChatId = useIdeStore((s) => s.setActiveChatId);
  const addChat = useIdeStore((s) => s.addChat);
  const deleteChat = useIdeStore((s) => s.deleteChat);
  const activity = useIdeStore(useShallow(selectChatActivity));
  const unreadChatIds = useChatTurnOutcomes((s) => s.unread);
  const unread = useBotInbox((state) =>
    bot ? (state.unread[botInboxKey(bot.hostId, bot.id)] ?? 0) : 0,
  );
  const hostChoices = useHostChoices();
  const [chatsMenuOpen, setChatsMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  if (!bot) return null;

  const activeChat = chats.find((chat) => chat.id === activeChatId) ?? null;
  const onHomeChat = !activeChat || activeChat.id === bot.homeChatId;
  const otherChats = chats
    .filter((chat) => chat.id !== bot.homeChatId)
    .sort(byPinnedThenRecent)
    .slice(0, LISTED_CHATS);
  const otherChatsUnseen = otherChats.some(
    (chat) => Boolean(unreadChatIds[chat.id]) && chat.id !== activeChatId,
  );
  const host =
    bot.hostId === LOCAL_HOST_ID
      ? null
      : (hostChoices.find((item) => item.id === bot.hostId)?.label ??
        bot.hostId);
  const subtitle = [status === "idle" ? null : statusLabel(status), host]
    .filter(Boolean)
    .join(" · ");

  const showHome = () => setActiveChatId(project.id, bot.homeChatId);

  return (
    <div className="shrink-0 px-3 pt-2">
      <div className="flex min-h-11 items-center gap-3 pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <BotStatusAvatar
            bot={bot}
            className="size-8 text-sm"
            status={status}
          />
          <div className="flex min-w-0 flex-col">
            <div className="flex min-w-0 items-center gap-1 text-sm leading-5">
              {onHomeChat ? (
                <span className="truncate font-medium">{bot.name}</span>
              ) : (
                <>
                  <button
                    className="shrink-0 truncate font-medium text-muted-foreground hover:text-foreground"
                    onClick={showHome}
                    title={t("backTo", { name: bot.name })}
                    type="button"
                  >
                    {bot.name}
                  </button>
                  <ChevronRight
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span className="truncate font-medium">
                    {activeChat?.title}
                  </span>
                </>
              )}
            </div>
            {subtitle ? (
              <span className="truncate text-muted-foreground text-xs">
                {subtitle}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <DropdownMenu onOpenChange={setChatsMenuOpen} open={chatsMenuOpen}>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("chatsWith", { name: bot.name })}
                  className="relative text-muted-foreground hover:text-foreground"
                  size="icon-sm"
                  title={t("chatsWith", { name: bot.name })}
                  type="button"
                  variant="ghost"
                />
              }
            >
              <MessagesSquare className="size-4" />
              {otherChatsUnseen ? (
                <span
                  aria-hidden
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-green-500"
                />
              ) : null}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuItem onClick={() => addChat(project.id)}>
                <SquarePen className="size-4" />
                {workspaceT("newChat")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={showHome}>
                <BotStatusAvatar
                  bot={bot}
                  className="size-4 text-[0.5rem]"
                  status="idle"
                />
                <span className="min-w-0 flex-1 truncate">
                  {t("conversation")}
                </span>
              </DropdownMenuItem>
              {otherChats.length > 0 ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{t("otherChats")}</DropdownMenuLabel>
                    {otherChats.map((chat) => (
                      <DropdownMenuItem
                        key={chat.id}
                        onClick={() => setActiveChatId(project.id, chat.id)}
                      >
                        <ChatStatusIndicator
                          awaiting={isChatWaitingOnUser(activity, chat.id)}
                          completed={
                            Boolean(unreadChatIds[chat.id]) &&
                            chat.id !== activeChatId
                          }
                          running={isChatRunning(activity, chat.id)}
                          titleGenerating={false}
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {chat.title}
                        </span>
                        <span className="shrink-0 text-muted-foreground text-xs">
                          {formatLastActiveTime(
                            chat.updatedAt || chat.createdAt,
                            relativeTimeFormatter,
                          )}
                        </span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            aria-label={t("inboxFor", { name: bot.name })}
            className="relative text-muted-foreground hover:text-foreground"
            onClick={() => showBotInbox(bot.hostId, bot.id)}
            size="icon-sm"
            title={t("inboxFor", { name: bot.name })}
            type="button"
            variant="ghost"
          >
            <Bell className="size-4" />
            {unread > 0 ? (
              <span className="-top-1 -right-1 absolute">
                <BotUnreadBadge
                  count={unread}
                  label={t("unreadCount", { count: unread })}
                />
              </span>
            ) : null}
          </Button>
          <Button
            aria-label={t("schedulesFor", { name: bot.name })}
            className="text-muted-foreground hover:text-foreground"
            onClick={() => showBotSchedules(bot.hostId, bot.id)}
            size="icon-sm"
            title={t("schedulesFor", { name: bot.name })}
            type="button"
            variant="ghost"
          >
            <CalendarClock className="size-4" />
          </Button>
          <DropdownMenu onOpenChange={setMoreMenuOpen} open={moreMenuOpen}>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("botActions", { name: bot.name })}
                  className="text-muted-foreground hover:text-foreground"
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                />
              }
            >
              <Ellipsis className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              {/* The chat on screen, when it is not the Bot's home chat. */}
              {activeChat && !onHomeChat ? (
                <>
                  <DropdownMenuItem
                    onClick={() => {
                      deleteChat(activeChat.id);
                      showHome();
                    }}
                  >
                    <Archive className="size-4" />
                    {projectsT("archiveChat")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              ) : null}
              <BotActionsMenuItems bot={bot} />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
};
