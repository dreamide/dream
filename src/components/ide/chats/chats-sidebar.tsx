import {
  Archive,
  ChevronDown,
  Ellipsis,
  FilePenLine,
  FolderInput,
  Pin,
  PinOff,
  SquarePen,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type FormEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SearchInput } from "@/components/ui/search-input";
import { getClientPlatform } from "@/lib/connections/platform";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { cn } from "@/lib/utils";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { getProjectHostId } from "../../../../electron/shared/persisted-state-codec.js";
import { EditChatDialog } from "../chat/edit-chat-dialog";
import {
  isChatRunning,
  isChatWaitingOnUser,
  selectChatActivity,
} from "../chat-activity";
import { ChatHistoryList } from "../chat-history-list";
import { ChatStatusIndicator } from "../chat-status-indicator";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { byPinnedThenRecent } from "../ide-state";
import { useIdeStore } from "../ide-store";
import { useHostChoices } from "../ssh/use-host-choices";
import {
  standaloneProjectsById,
  useStartStandaloneChat,
} from "../standalone-chats";
import { CHATS_SIDEBAR_WIDTH_PX } from "../workspace/constants";
import { type ChatDateGroup, chatDateGroup } from "./chat-date-group";
import { ConvertChatDialog } from "./convert-chat-dialog";

const GROUP_LABEL_KEYS = {
  pinned: "chatGroupPinned",
  today: "chatGroupToday",
  yesterday: "chatGroupYesterday",
  previous7Days: "chatGroupPrevious7Days",
  previous30Days: "chatGroupPrevious30Days",
  older: "chatGroupOlder",
} as const satisfies Record<ChatDateGroup, string>;

/** The current instant, renewed just after each local midnight. */
const useLocalDayClock = () => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      midnight.getTime() - Date.now() + 1000,
    );
    return () => window.clearTimeout(timer);
  }, [now]);
  return now;
};

export interface ChatsSidebarProps {
  /** The standalone chat's Project on screen; its chat is the selected one. */
  project: ProjectConfig;
  /**
   * Whether the sidebar is on screen and usable. Its menus and rename dialog
   * render outside it, so they close when it is hidden or Settings covers it.
   */
  shown: boolean;
}

/**
 * The Chats view's fixed left sidebar: every standalone chat on every Host,
 * pinned first and then by the day it was last active. It belongs to the
 * shell rather than to one chat's workspace, so switching chats keeps its
 * search and scroll position.
 */
const ChatsSidebarImpl = ({ project, shown }: ChatsSidebarProps) => {
  const t = useTranslations("projects");
  const workspaceT = useTranslations("workspace");
  const panelsT = useTranslations("panels");
  const chatT = useTranslations("chat");
  const commonT = useTranslations("common");
  const sshT = useTranslations("sshHosts");
  const allChats = useIdeStore((s) => s.chats);
  const openProjects = useIdeStore((s) => s.projects);
  const closedProjects = useIdeStore((s) => s.closedProjects);
  const hosts = useIdeStore((s) => s.hosts);
  const setActiveChatId = useIdeStore((s) => s.setActiveChatId);
  const revealChat = useIdeStore((s) => s.revealChat);
  const deleteChat = useIdeStore((s) => s.deleteChat);
  const toggleChatPinned = useIdeStore((s) => s.toggleChatPinned);
  const updateChat = useIdeStore((s) => s.updateChat);
  const titleGeneratingChatIds = useIdeStore((s) => s.titleGeneratingChatIds);
  const activity = useIdeStore(useShallow(selectChatActivity));
  const unreadChatIds = useChatTurnOutcomes((s) => s.unread);
  const hostChoices = useHostChoices();
  const startStandaloneChat = useStartStandaloneChat();
  const now = useLocalDayClock();

  const [searchQuery, setSearchQuery] = useState("");
  const [renaming, setRenaming] = useState<{
    chatId: string;
    value: string;
  } | null>(null);
  const [menuChatId, setMenuChatId] = useState<string | null>(null);
  const [hostMenuOpen, setHostMenuOpen] = useState(false);
  const [converting, setConverting] = useState<{
    chat: ChatConfig;
    hostId: string;
  } | null>(null);

  useEffect(() => {
    if (shown) return;
    setMenuChatId(null);
    setHostMenuOpen(false);
    setRenaming(null);
    setConverting(null);
  }, [shown]);

  const activeChatId = project.ui.activeChatId;
  // New chat starts beside the shown chat, on its Host, unless that Host is
  // not connected: then on this machine.
  const shownHostId = getProjectHostId(project);
  const newChatHostId =
    shownHostId === LOCAL_HOST_ID || hosts[shownHostId]?.state === "connected"
      ? shownHostId
      : undefined;

  const standaloneProjects = useMemo(
    () => standaloneProjectsById(openProjects, closedProjects),
    [closedProjects, openProjects],
  );
  const chats = useMemo(
    () =>
      allChats
        .filter(
          (chat) =>
            chat.deletedAt === null && standaloneProjects.has(chat.projectId),
        )
        .sort(byPinnedThenRecent),
    [allChats, standaloneProjects],
  );
  const hostLabels = useMemo(
    () => new Map(hostChoices.map((host) => [host.id, host.label])),
    [hostChoices],
  );
  /** Hosts a chat can be started on besides this machine. */
  const otherConnectedHosts = useMemo(
    () => hostChoices.filter((host) => hosts[host.id]?.state === "connected"),
    [hostChoices, hosts],
  );

  const groupOf = useCallback(
    (chat: ChatConfig) => {
      const group = chatDateGroup(chat, now);
      return { key: group, label: t(GROUP_LABEL_KEYS[group]) };
    },
    [now, t],
  );

  const selectChat = useCallback(
    (chat: ChatConfig) => {
      if (chat.projectId === project.id) {
        setActiveChatId(project.id, chat.id);
        return;
      }
      void revealChat(chat.id, "standalone");
    },
    [project.id, revealChat, setActiveChatId],
  );

  const submitRename = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const title = renaming?.value.trim();
      if (!renaming || !title) return;
      updateChat(renaming.chatId, (current) => ({ ...current, title }));
      setRenaming(null);
    },
    [renaming, updateChat],
  );

  return (
    <nav
      aria-label={commonT("chats")}
      className="flex h-full shrink-0 flex-col border-border border-e bg-surface-100 dark:bg-surface-950"
      id="chats-sidebar"
      style={{ width: CHATS_SIDEBAR_WIDTH_PX }}
    >
      <div className="space-y-2 p-2">
        <div className="flex items-center gap-1">
          <Button
            className="min-w-0 flex-1 justify-start gap-2 px-2"
            onClick={() => void startStandaloneChat(newChatHostId)}
            type="button"
            variant="ghost"
          >
            <SquarePen className="size-4 shrink-0" />
            <span className="truncate">{workspaceT("newChat")}</span>
          </Button>
          {otherConnectedHosts.length > 0 ? (
            <DropdownMenu onOpenChange={setHostMenuOpen} open={hostMenuOpen}>
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label={t("newChatOn")}
                    className="text-muted-foreground hover:text-foreground"
                    size="icon-sm"
                    title={t("newChatOn")}
                    type="button"
                    variant="ghost"
                  />
                }
              >
                <ChevronDown className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => void startStandaloneChat()}>
                  {getClientPlatform().kind === "web"
                    ? getClientPlatform().homeLabel
                    : sshT("localMachine")}
                </DropdownMenuItem>
                {otherConnectedHosts.map((host) => (
                  <DropdownMenuItem
                    key={host.id}
                    onClick={() => void startStandaloneChat(host.id)}
                  >
                    {host.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
        <SearchInput
          clearLabel={panelsT("clearSearch")}
          onValueChange={setSearchQuery}
          placeholder={workspaceT("searchChats")}
          value={searchQuery}
        />
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="px-2 pt-1 pb-3">
          <ChatHistoryList
            activeChatId={activeChatId}
            chats={chats}
            emptyLabel={
              searchQuery.trim() ? t("noMatchingChats") : t("noStandaloneChats")
            }
            groupOf={groupOf}
            query={searchQuery}
            renderChat={(chat, { disclosure, reserveDisclosureSpace }) => {
              const selected = chat.id === activeChatId;
              const menuOpen = menuChatId === chat.id;
              const chatProject = standaloneProjects.get(chat.projectId);
              const chatHostId = chatProject
                ? getProjectHostId(chatProject)
                : null;
              // Once it has had a turn, its folder can become a project.
              const canPromote = Boolean(chatProject) && chat.messageCount > 0;
              return (
                <div
                  className={cn(
                    "group relative min-w-0 rounded-md",
                    selected
                      ? "bg-surface-200 dark:bg-surface-800"
                      : "hover:bg-surface-200/60 dark:hover:bg-surface-800/60",
                  )}
                >
                  {disclosure ? (
                    <div className="-translate-y-1/2 absolute start-1 top-1/2 z-10 flex">
                      {disclosure}
                    </div>
                  ) : null}
                  <button
                    aria-current={selected ? "page" : undefined}
                    className={cn(
                      "flex w-full min-w-0 items-center gap-2 rounded-[inherit] py-1.5 pe-9 text-left",
                      reserveDisclosureSpace ? "ps-9" : "ps-2",
                    )}
                    onClick={(event) => {
                      selectChat(chat);
                      if (event.detail > 0) event.currentTarget.blur();
                    }}
                    type="button"
                  >
                    <ChatStatusIndicator
                      awaiting={isChatWaitingOnUser(activity, chat.id)}
                      completed={Boolean(unreadChatIds[chat.id]) && !selected}
                      running={isChatRunning(activity, chat.id)}
                      titleGenerating={Boolean(titleGeneratingChatIds[chat.id])}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm leading-5">
                        {chat.title}
                      </span>
                      {chatHostId && chatHostId !== LOCAL_HOST_ID ? (
                        <span className="block truncate text-muted-foreground text-xs">
                          {hostLabels.get(chatHostId) ?? chatHostId}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <div
                    className={cn(
                      "-translate-y-1/2 absolute top-1/2 right-1 flex",
                      menuOpen
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                    )}
                  >
                    <DropdownMenu
                      onOpenChange={(open) =>
                        setMenuChatId(open ? chat.id : null)
                      }
                      open={menuOpen}
                    >
                      <DropdownMenuTrigger
                        render={
                          <Button
                            aria-label={chatT("chatActions", {
                              title: chat.title,
                            })}
                            className="size-7 p-0 text-muted-foreground hover:text-foreground"
                            size="icon-sm"
                            type="button"
                            variant="ghost"
                          />
                        }
                      >
                        <Ellipsis className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-48">
                        <DropdownMenuItem
                          onClick={() =>
                            setRenaming({ chatId: chat.id, value: chat.title })
                          }
                        >
                          <FilePenLine className="size-4" />
                          {t("renameChat")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => toggleChatPinned(chat.id)}
                        >
                          {chat.pinned ? (
                            <PinOff className="size-4" />
                          ) : (
                            <Pin className="size-4" />
                          )}
                          {t(chat.pinned ? "unpinChat" : "pinChat")}
                        </DropdownMenuItem>
                        {canPromote ? (
                          <DropdownMenuItem
                            onClick={() =>
                              setConverting({
                                chat,
                                hostId: chatHostId ?? LOCAL_HOST_ID,
                              })
                            }
                          >
                            <FolderInput className="size-4" />
                            {t("turnIntoProject")}
                          </DropdownMenuItem>
                        ) : null}
                        <DropdownMenuItem onClick={() => deleteChat(chat.id)}>
                          <Archive className="size-4" />
                          {t("archiveChat")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              );
            }}
          />
        </div>
      </ScrollArea>

      <EditChatDialog
        editValue={renaming?.value ?? ""}
        onClose={() => setRenaming(null)}
        onEditValueChange={(value) =>
          setRenaming((current) => (current ? { ...current, value } : current))
        }
        onSubmit={submitRename}
        open={renaming !== null}
      />
      {converting ? (
        <ConvertChatDialog
          chat={converting.chat}
          hostId={converting.hostId}
          onClose={() => setConverting(null)}
        />
      ) : null}
    </nav>
  );
};

export const ChatsSidebar = memo(ChatsSidebarImpl);
ChatsSidebar.displayName = "ChatsSidebar";
