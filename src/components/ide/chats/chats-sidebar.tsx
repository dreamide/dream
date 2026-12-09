import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import {
  Archive,
  ArrowDownWideNarrow,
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
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SearchInput } from "@/components/ui/search-input";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { cn } from "@/lib/utils";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { EditChatDialog } from "../chat/edit-chat-dialog";
import {
  isChatRunning,
  isChatWaitingOnUser,
  selectChatActivity,
} from "../chat-activity";
import { ChatHistoryList } from "../chat-history-list";
import { ChatStatusIndicator } from "../chat-status-indicator";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { byPinnedThenCreated, byPinnedThenRecent } from "../ide-state";
import { useIdeStore } from "../ide-store";
import {
  standaloneProjectsById,
  useStartStandaloneChat,
} from "../standalone-chats";
import { SIDEBAR_COLUMN_CLASS_NAME } from "../workspace/constants";
import { ConvertChatDialog } from "./convert-chat-dialog";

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
 * The Chats view's left sidebar lists standalone chats on the active Host,
 * with pinned chats first. It belongs to the shell so switching chats keeps
 * its search and scroll position.
 */
const ChatsSidebarImpl = ({ project, shown }: ChatsSidebarProps) => {
  const t = useTranslations("projects");
  const workspaceT = useTranslations("workspace");
  const panelsT = useTranslations("panels");
  const chatT = useTranslations("chat");
  const commonT = useTranslations("common");
  const allChats = useIdeStore((s) => s.chats);
  const chatSort = useIdeStore((s) =>
    s.chatSort === "createdDesc" || s.chatSort === "createdAsc"
      ? "createdDesc"
      : "recent",
  );
  const setChatSort = useIdeStore((s) => s.setChatSort);
  const openProjects = useIdeStore((s) => s.projects);
  const closedProjects = useIdeStore((s) => s.closedProjects);
  const activeHostId = useIdeStore((s) => s.activeHostId);
  const setActiveChatId = useIdeStore((s) => s.setActiveChatId);
  const revealChat = useIdeStore((s) => s.revealChat);
  const deleteChat = useIdeStore((s) => s.deleteChat);
  const toggleChatPinned = useIdeStore((s) => s.toggleChatPinned);
  const updateChat = useIdeStore((s) => s.updateChat);
  const titleGeneratingChatIds = useIdeStore((s) => s.titleGeneratingChatIds);
  const activity = useIdeStore(useShallow(selectChatActivity));
  const unreadChatIds = useChatTurnOutcomes((s) => s.unread);
  const startStandaloneChat = useStartStandaloneChat();

  const [searchQuery, setSearchQuery] = useState("");
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState<{
    chatId: string;
    value: string;
  } | null>(null);
  const [menuChatId, setMenuChatId] = useState<string | null>(null);
  const [converting, setConverting] = useState<{
    chat: ChatConfig;
    hostId: string;
  } | null>(null);

  useEffect(() => {
    if (shown) return;
    setSortMenuOpen(false);
    setMenuChatId(null);
    setRenaming(null);
    setConverting(null);
  }, [shown]);

  const activeChatId = project.ui.activeChatId;

  const standaloneProjects = useMemo(
    () => standaloneProjectsById(openProjects, closedProjects, activeHostId),
    [activeHostId, closedProjects, openProjects],
  );
  const chats = useMemo(
    () =>
      allChats
        .filter(
          (chat) =>
            chat.deletedAt === null && standaloneProjects.has(chat.projectId),
        )
        .sort(chatSort === "recent" ? byPinnedThenRecent : byPinnedThenCreated),
    [allChats, chatSort, standaloneProjects],
  );

  const groupOf = useCallback(
    (chat: ChatConfig) =>
      chat.pinned
        ? { key: "pinned", label: t("chatGroupPinned") }
        : {
            key: "unpinned",
            label: t(chatSort === "recent" ? "chatGroupRecents" : "chats"),
          },
    [chatSort, t],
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
      className={SIDEBAR_COLUMN_CLASS_NAME}
      id="chats-sidebar"
    >
      <div className="space-y-2 p-2">
        <div className="flex items-center gap-1">
          <Button
            className="min-w-0 flex-1 justify-start gap-2 px-2"
            onClick={() => void startStandaloneChat(activeHostId)}
            type="button"
            variant="ghost"
          >
            <SquarePen className="size-4 shrink-0" />
            <span className="truncate">{workspaceT("newChat")}</span>
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <SearchInput
            className="min-w-0 flex-1"
            clearLabel={panelsT("clearSearch")}
            onValueChange={setSearchQuery}
            placeholder={workspaceT("searchChats")}
            value={searchQuery}
          />
          <DropdownMenu
            onOpenChange={setSortMenuOpen}
            open={shown && sortMenuOpen}
          >
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("chatSort.label")}
                  className="text-muted-foreground"
                  size="icon-sm"
                  title={t("chatSort.label")}
                  type="button"
                  variant="ghost"
                />
              }
            >
              <ArrowDownWideNarrow aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max">
              <DropdownMenuRadioGroup
                onValueChange={setChatSort}
                value={chatSort}
              >
                <DropdownMenuRadioItem closeOnClick value="recent">
                  {t("chatSort.lastUpdated")}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem closeOnClick value="createdDesc">
                  {t("chatSort.created")}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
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
