import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import {
  Archive,
  ArrowDownWideNarrow,
  Ellipsis,
  FilePenLine,
  FolderInput,
  PanelLeft,
  Pin,
  PinOff,
  SquarePen,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type FormEvent,
  memo,
  type ReactNode,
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
import {
  SIDEBAR_COLUMN_CLASS_NAME,
  SIDEBAR_WIDTH_PX,
} from "../workspace/constants";
import { WorkspaceNavButton } from "../workspace/nav-button";
import { SettingsButton } from "../workspace/settings-button";
import { ConvertChatDialog } from "./convert-chat-dialog";

export interface ChatsSidebarProps {
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  /** The standalone chat's Project on screen; its chat is the selected one. */
  project: ProjectConfig;
  /**
   * Whether the sidebar is on screen and usable. Its menus and rename dialog
   * render outside it, so they close when it is hidden or Settings covers it.
   */
  shown: boolean;
}

interface ChatsSidebarRowProps {
  actionsLabel: string;
  awaiting: boolean;
  chat: ChatConfig;
  completed: boolean;
  disclosure: ReactNode;
  menuOpen: boolean;
  onOpenMenu: (chat: ChatConfig, anchor: HTMLButtonElement) => void;
  onSelect: (chat: ChatConfig) => void;
  reserveDisclosureSpace: boolean;
  running: boolean;
  selected: boolean;
  titleGenerating: boolean;
}

/**
 * One standalone chat row. Memoized with primitive status props and a plain
 * trigger button (instead of a per-row DropdownMenu/FloatingRootStore) so
 * switching chats only re-renders the outgoing and incoming rows.
 */
const ChatsSidebarRow = memo(
  ({
    actionsLabel,
    awaiting,
    chat,
    completed,
    disclosure,
    menuOpen,
    onOpenMenu,
    onSelect,
    reserveDisclosureSpace,
    running,
    selected,
    titleGenerating,
  }: ChatsSidebarRowProps) => (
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
          onSelect(chat);
          if (event.detail > 0) event.currentTarget.blur();
        }}
        type="button"
      >
        <ChatStatusIndicator
          awaiting={awaiting}
          completed={completed}
          running={running}
          titleGenerating={titleGenerating}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm leading-5">{chat.title}</span>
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
        <Button
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          aria-label={actionsLabel}
          className="size-7 p-0 text-muted-foreground hover:text-foreground"
          onClick={(event) => onOpenMenu(chat, event.currentTarget)}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <Ellipsis className="size-4" />
        </Button>
      </div>
    </div>
  ),
);
ChatsSidebarRow.displayName = "ChatsSidebarRow";

/**
 * The Chats view's left sidebar lists standalone chats on the active Host,
 * with pinned chats first. It belongs to the shell so switching chats keeps
 * its search and scroll position.
 */
const ChatsSidebarImpl = ({
  collapsed,
  onCollapsedChange,
  project,
  shown,
}: ChatsSidebarProps) => {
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
  const [menuTarget, setMenuTarget] = useState<{
    anchor: HTMLButtonElement;
    chat: ChatConfig;
  } | null>(null);
  const [converting, setConverting] = useState<{
    chat: ChatConfig;
    hostId: string;
  } | null>(null);

  useEffect(() => {
    if (shown && !collapsed) return;
    setSortMenuOpen(false);
    setMenuTarget(null);
    setRenaming(null);
    setConverting(null);
  }, [shown, collapsed]);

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

  const openRowMenu = useCallback(
    (chat: ChatConfig, anchor: HTMLButtonElement) => {
      setMenuTarget((current) =>
        current?.chat.id === chat.id ? null : { anchor, chat },
      );
    },
    [],
  );

  const menuChat = menuTarget
    ? (chats.find((item) => item.id === menuTarget.chat.id) ?? null)
    : null;
  const menuProject = menuChat
    ? standaloneProjects.get(menuChat.projectId)
    : undefined;
  const menuHostId = menuProject ? getProjectHostId(menuProject) : null;
  // Once it has had a turn, its folder can become a project.
  const canPromoteMenuChat =
    Boolean(menuProject) && (menuChat?.messageCount ?? 0) > 0;

  const renderChat = useCallback(
    (
      chat: ChatConfig,
      {
        disclosure,
        reserveDisclosureSpace,
      }: { disclosure: ReactNode; reserveDisclosureSpace: boolean },
    ) => {
      const selected = chat.id === activeChatId;
      return (
        <ChatsSidebarRow
          actionsLabel={chatT("chatActions", { title: chat.title })}
          awaiting={isChatWaitingOnUser(activity, chat.id)}
          chat={chat}
          completed={Boolean(unreadChatIds[chat.id]) && !selected}
          disclosure={disclosure}
          menuOpen={menuTarget?.chat.id === chat.id}
          onOpenMenu={openRowMenu}
          onSelect={selectChat}
          reserveDisclosureSpace={reserveDisclosureSpace}
          running={isChatRunning(activity, chat.id)}
          selected={selected}
          titleGenerating={Boolean(titleGeneratingChatIds[chat.id])}
        />
      );
    },
    [
      activeChatId,
      activity,
      chatT,
      menuTarget?.chat.id,
      openRowMenu,
      selectChat,
      titleGeneratingChatIds,
      unreadChatIds,
    ],
  );

  const startChat = () => void startStandaloneChat(activeHostId);

  return (
    <nav
      aria-label={commonT("chats")}
      className="relative isolate flex h-full flex-col overflow-hidden"
      id="chats-sidebar"
    >
      <div
        aria-hidden
        className={cn(
          SIDEBAR_COLUMN_CLASS_NAME,
          "absolute inset-0 -z-10 motion-safe:transition-opacity motion-safe:duration-200 motion-safe:ease-in-out",
          collapsed && "opacity-0",
        )}
      />
      <div className="relative z-10 m-2 h-9 shrink-0">
        <Button
          aria-label={workspaceT("newChat")}
          className={cn(
            "absolute top-0 left-0 min-w-8 justify-start gap-2 overflow-hidden px-[7px] duration-200 ease-in-out motion-reduce:transition-none",
            collapsed
              ? "h-8 w-full translate-y-9 text-muted-foreground hover:text-foreground"
              : "w-[calc(100%-2.25rem)]",
          )}
          onClick={startChat}
          title={collapsed ? workspaceT("newChat") : undefined}
          type="button"
          variant="ghost"
        >
          <SquarePen className="size-4 shrink-0" />
          <span
            className={cn(
              "truncate motion-safe:transition-opacity",
              collapsed && "opacity-0",
            )}
          >
            {workspaceT("newChat")}
          </span>
        </Button>
        <WorkspaceNavButton
          aria-expanded={!collapsed}
          className="absolute top-0 right-0 aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted aria-expanded:hover:text-foreground"
          onClick={() => onCollapsedChange(!collapsed)}
          title={commonT(collapsed ? "expand" : "collapse")}
          type="button"
        >
          <PanelLeft className="size-4" />
        </WorkspaceNavButton>
      </div>
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col motion-safe:transition-[opacity,visibility] motion-safe:duration-100",
          collapsed ? "invisible opacity-0" : "motion-safe:delay-100",
        )}
        inert={collapsed}
        style={{ width: SIDEBAR_WIDTH_PX }}
      >
        <div className="flex items-center gap-1 px-2 pb-2">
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
        <ScrollArea className="min-h-0 flex-1">
          <div className="px-2 pt-1 pb-3">
            <ChatHistoryList
              activeChatId={activeChatId}
              chats={chats}
              emptyLabel={
                searchQuery.trim()
                  ? t("noMatchingChats")
                  : t("noStandaloneChats")
              }
              groupOf={groupOf}
              query={searchQuery}
              renderChat={renderChat}
            />
          </div>
        </ScrollArea>
      </div>
      <SettingsButton className="m-2 self-start" />

      {menuTarget && menuChat ? (
        <DropdownMenu
          onOpenChange={(open) => {
            if (!open) setMenuTarget(null);
          }}
          open={shown}
        >
          <DropdownMenuContent
            align="start"
            anchor={menuTarget.anchor}
            className="w-48"
          >
            <DropdownMenuItem
              onClick={() => {
                setMenuTarget(null);
                setRenaming({ chatId: menuChat.id, value: menuChat.title });
              }}
            >
              <FilePenLine className="size-4" />
              {t("renameChat")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                setMenuTarget(null);
                toggleChatPinned(menuChat.id);
              }}
            >
              {menuChat.pinned ? (
                <PinOff className="size-4" />
              ) : (
                <Pin className="size-4" />
              )}
              {t(menuChat.pinned ? "unpinChat" : "pinChat")}
            </DropdownMenuItem>
            {canPromoteMenuChat ? (
              <DropdownMenuItem
                onClick={() => {
                  setMenuTarget(null);
                  setConverting({
                    chat: menuChat,
                    hostId: menuHostId ?? LOCAL_HOST_ID,
                  });
                }}
              >
                <FolderInput className="size-4" />
                {t("turnIntoProject")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onClick={() => {
                setMenuTarget(null);
                deleteChat(menuChat.id);
              }}
            >
              <Archive className="size-4" />
              {t("archiveChat")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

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
