// The top of a Bot's conversation in the Bots view: who it is and what it
// is doing, and the chat on screen when it is not the Bot's home chat, with
// the chat menu every chat header has (edit, pin, archive). Its other chats
// are in its side nav's history; its profile is in its right rail.
import {
  Archive,
  ChevronRight,
  Ellipsis,
  FilePenLine,
  Pin,
  PinOff,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { RenameChatDialog } from "../chat/edit-chat-dialog";
import { useIdeStore } from "../ide-store";
import { useHostChoices } from "../ssh/use-host-choices";
import { useBotOfProject } from "./bot-catalog";
import { showEditBotDialog } from "./bot-dialog-state";
import { useBotStatuses } from "./bot-status";
import {
  BotStatusAvatar,
  BotStatusIndicator,
  useBotStatusLabel,
} from "./bot-status-avatar";

export const BotHeader = ({ project }: { project: ProjectConfig }) => {
  const t = useTranslations("bots");
  const projectsT = useTranslations("projects");
  const chatT = useTranslations("chat");
  const commonT = useTranslations("common");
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
  const deleteChat = useIdeStore((s) => s.deleteChat);
  const toggleChatPinned = useIdeStore((s) => s.toggleChatPinned);
  const hostChoices = useHostChoices();
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState<ChatConfig | null>(null);

  if (!bot) return null;

  const activeChat = chats.find((chat) => chat.id === activeChatId) ?? null;
  const onHomeChat = !activeChat || activeChat.id === bot.homeChatId;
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
          <button
            aria-label={t("settings")}
            className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onDoubleClick={() => showEditBotDialog(bot)}
            type="button"
          >
            <BotStatusAvatar
              bot={bot}
              className="size-8 text-sm"
              status={status}
            />
          </button>
          <div className="flex min-w-0 flex-col">
            <div className="flex min-w-0 items-center gap-1.5 text-sm leading-5">
              {onHomeChat ? (
                <button
                  className="truncate text-left font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onDoubleClick={() => showEditBotDialog(bot)}
                  type="button"
                >
                  {bot.name}
                </button>
              ) : (
                <>
                  <button
                    className="shrink-0 truncate font-medium text-muted-foreground hover:text-foreground"
                    onClick={showHome}
                    onDoubleClick={() => showEditBotDialog(bot)}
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
              <BotStatusIndicator status={status} />
            </div>
            {subtitle ? (
              <span className="truncate text-muted-foreground text-xs">
                {subtitle}
              </span>
            ) : null}
          </div>
        </div>

        {/* The chat on screen, when it is not the Bot's home chat. */}
        {activeChat && !onHomeChat ? (
          <DropdownMenu onOpenChange={setChatMenuOpen} open={chatMenuOpen}>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={chatT("chatActions", { title: activeChat.title })}
                  className="h-8 w-8 p-0"
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                />
              }
            >
              <Ellipsis className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={() => setRenaming(activeChat)}>
                <FilePenLine className="size-4" />
                {commonT("edit")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => toggleChatPinned(activeChat.id)}>
                {activeChat.pinned ? (
                  <PinOff className="size-4" />
                ) : (
                  <Pin className="size-4" />
                )}
                {projectsT(activeChat.pinned ? "unpinChat" : "pinChat")}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  deleteChat(activeChat.id);
                  showHome();
                }}
              >
                <Archive className="size-4" />
                {commonT("archive")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <RenameChatDialog chat={renaming} onClose={() => setRenaming(null)} />
      </div>
    </div>
  );
};
