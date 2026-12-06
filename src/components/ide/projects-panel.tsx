import { Archive, FolderTree, FolderX, Pin, PinOff } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SearchInput } from "@/components/ui/search-input";
import { cn } from "@/lib/utils";
import type {
  ChatConfig,
  ProjectConfig,
  ProjectGitWorktreeInfo,
} from "@/types/ide";
import { getProjectHostId } from "../../../electron/shared/persisted-state-codec.js";
import { formatLastActiveTime } from "./activity-time";
import { useBotOfProject } from "./bots/bot-catalog";
import {
  isChatRunning,
  isChatWaitingOnUser,
  selectChatActivity,
} from "./chat-activity";
import { ChatHistoryList } from "./chat-history-list";
import { ChatStatusIndicator } from "./chat-status-indicator";
import { useChatTurnOutcomes } from "./chat-turn-outcome";
import { RemoveWorktreeDialog } from "./git-actions/remove-worktree-dialog";
import { byPinnedThenRecent, normalizeProjectPathKey } from "./ide-state";
import { useIdeStore } from "./ide-store";
import { projectResourceKey, useProjectResource } from "./project-resources";

type WorktreeRepoPaths = { mainWorktreePath: string; repoRoot: string };

/** The project's app-managed worktrees, read while the sidebar is shown. */
const useAppManagedWorktrees = (project: ProjectConfig, visible: boolean) => {
  const resource = useProjectResource(
    projectResourceKey("gitWorktrees", project.path, {
      hostId: getProjectHostId(project),
    }),
    { active: visible },
  );
  const payload = resource.error === undefined ? resource.data : undefined;
  const repoPaths = useMemo<WorktreeRepoPaths | null>(
    () =>
      payload?.repoRoot && payload.mainWorktreePath
        ? {
            mainWorktreePath: payload.mainWorktreePath,
            repoRoot: payload.repoRoot,
          }
        : null,
    [payload],
  );
  const worktrees = useMemo<ProjectGitWorktreeInfo[]>(
    () =>
      // Not a repository, or git failed: no worktrees to list.
      (payload?.worktrees ?? [])
        .filter((worktree) => worktree.appManaged && !worktree.bare)
        .sort((left, right) =>
          (left.branch ?? left.path).localeCompare(right.branch ?? right.path),
        ),
    [payload],
  );

  return { loading: resource.loading, repoPaths, worktrees };
};

/**
 * A Project's chat history, shown over its workspace. Standalone chats have
 * the Chats sidebar instead (chats/chats-sidebar.tsx). A Bot's history
 * starts with its main chat, which is always there and is never pinned or
 * archived, above its other chats.
 */
export const ProjectSidebar = ({
  className,
  onChatSelect,
  project,
  visible = true,
}: {
  className?: string;
  onChatSelect?: () => void;
  project: ProjectConfig;
  /** Whether the sidebar is on screen; its worktrees are read only then. */
  visible?: boolean;
}) => {
  const locale = useLocale();
  const projectsT = useTranslations("projects");
  const botsT = useTranslations("bots");
  const panelsT = useTranslations("panels");
  const worktreeT = useTranslations("worktrees");
  const relativeTimeFormatter = useMemo(
    () =>
      new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" }),
    [locale],
  );
  const allChats = useIdeStore((s) => s.chats);
  const projectUi = useIdeStore(
    (s) => s.projects.find((item) => item.id === project.id)?.ui ?? project.ui,
  );
  const setActiveChatId = useIdeStore((s) => s.setActiveChatId);
  const activity = useIdeStore(useShallow(selectChatActivity));
  const unreadChatIds = useChatTurnOutcomes((s) => s.unread);
  const titleGeneratingChatIds = useIdeStore((s) => s.titleGeneratingChatIds);
  const deleteChat = useIdeStore((s) => s.deleteChat);
  const toggleChatPinned = useIdeStore((s) => s.toggleChatPinned);
  const addProject = useIdeStore((s) => s.addProject);
  const attachWorktreeProject = useIdeStore((s) => s.attachWorktreeProject);
  const {
    loading: worktreesLoading,
    repoPaths,
    worktrees,
  } = useAppManagedWorktrees(project, visible && !project.standalone);

  const [searchQuery, setSearchQuery] = useState("");
  const [pendingRemoveWorktree, setPendingRemoveWorktree] =
    useState<ProjectGitWorktreeInfo | null>(null);

  const bot = useBotOfProject(project.id);
  const homeChatId = bot?.homeChatId ?? null;
  const projectChats = useMemo<ChatConfig[]>(() => {
    return allChats
      .filter(
        (chat) => chat.deletedAt === null && chat.projectId === project.id,
      )
      .sort(byPinnedThenRecent);
  }, [allChats, project.id]);
  const homeChat = homeChatId
    ? (projectChats.find((chat) => chat.id === homeChatId) ?? null)
    : null;
  const activeProjectChats = useMemo(
    () =>
      homeChatId
        ? projectChats.filter((chat) => chat.id !== homeChatId)
        : projectChats,
    [homeChatId, projectChats],
  );
  const search = searchQuery.trim().toLowerCase();
  const homeChatShown =
    homeChat !== null &&
    (!search || botsT("mainChat").toLowerCase().includes(search));

  const activeChatId = projectUi.activeChatId;

  const handleChatSelect = useCallback(
    (chat: ChatConfig) => setActiveChatId(project.id, chat.id),
    [project.id, setActiveChatId],
  );

  const handleWorktreeSelect = useCallback(
    (worktree: ProjectGitWorktreeInfo) => {
      // Open it as a worktree project, so it gets the worktree footer and the
      // Complete worktree action, rather than as a plain folder.
      if (repoPaths) {
        void attachWorktreeProject(worktree, {
          ...repoPaths,
          hostId: project.hostId,
        });
      } else {
        addProject(worktree.path, { hostId: project.hostId });
      }
      onChatSelect?.();
    },
    [
      addProject,
      attachWorktreeProject,
      onChatSelect,
      project.hostId,
      repoPaths,
    ],
  );

  const renderChatRow = (
    chat: ChatConfig,
    {
      disclosure,
      reserveDisclosureSpace,
    }: { disclosure: ReactNode; reserveDisclosureSpace: boolean },
    // The Bot's main chat: named for what it is, and kept.
    main = false,
  ) => {
    const isActiveChat = chat.id === activeChatId;
    const isOpenChat = projectUi.openChatIds.includes(chat.id);
    // Running or waiting, here or on the host, whether or not
    // this window follows the turn (chat-activity.ts).
    const isRunning = isChatRunning(activity, chat.id);
    const isAwaiting = isChatWaitingOnUser(activity, chat.id);
    const isCompleted =
      Boolean(unreadChatIds[chat.id]) && chat.id !== activeChatId;
    const lastActiveAt = chat.updatedAt || chat.createdAt;

    return (
      <div
        className={cn(
          "group relative min-w-0 rounded-md border border-transparent",
          isActiveChat || isOpenChat || isRunning
            ? "bg-muted"
            : "hover:bg-surface-50 dark:hover:bg-surface-900",
        )}
      >
        {disclosure && (
          <div className="-translate-y-1/2 absolute start-1 top-1/2 z-10 flex">
            {disclosure}
          </div>
        )}
        <button
          className={cn(
            "w-full rounded-[inherit] pe-3 py-2 text-left",
            reserveDisclosureSpace ? "ps-9" : "ps-3",
          )}
          onClick={(event) => {
            handleChatSelect(chat);
            onChatSelect?.();
            if (event.detail > 0) {
              event.currentTarget.blur();
            }
          }}
          type="button"
        >
          <div
            className={cn(
              "flex min-w-0 items-center gap-2",
              main ? "pr-12" : "pr-16",
            )}
          >
            {chat.pinned && !main ? (
              <Pin
                aria-label={projectsT("pinnedChat")}
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            ) : null}
            <ChatStatusIndicator
              awaiting={isAwaiting}
              completed={isCompleted}
              running={isRunning}
              titleGenerating={Boolean(titleGeneratingChatIds[chat.id])}
            />
            <p className="min-w-0 flex-1 truncate text-sm leading-5">
              {main ? botsT("mainChat") : chat.title}
            </p>
          </div>
          <span
            className={cn(
              "-translate-y-1/2 absolute top-1/2 right-3 text-right text-muted-foreground text-xs",
              !main && "group-hover:opacity-0 group-focus-within:opacity-0",
            )}
          >
            {formatLastActiveTime(lastActiveAt, relativeTimeFormatter)}
          </span>
        </button>
        {main ? null : (
          <div className="-translate-y-1/2 absolute top-1/2 right-2 flex gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
            <Button
              aria-label={projectsT(
                chat.pinned ? "unpinNamedChat" : "pinNamedChat",
                { name: chat.title },
              )}
              aria-pressed={chat.pinned}
              className="size-7 rounded-md p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={(event) => {
                event.stopPropagation();
                if (event.detail > 0) {
                  event.currentTarget.blur();
                }
                toggleChatPinned(chat.id);
              }}
              size="icon-sm"
              title={projectsT(chat.pinned ? "unpinChat" : "pinChat")}
              type="button"
              variant="ghost"
            >
              {chat.pinned ? (
                <PinOff className="size-3.5" />
              ) : (
                <Pin className="size-3.5" />
              )}
            </Button>
            <Button
              aria-label={projectsT("archiveNamedChat", {
                name: chat.title,
              })}
              className="size-7 rounded-md p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={(event) => {
                event.stopPropagation();
                deleteChat(chat.id);
              }}
              size="icon-sm"
              title={projectsT("archiveChat")}
              type="button"
              variant="ghost"
            >
              <Archive className="size-3.5" />
            </Button>
          </div>
        )}
      </div>
    );
  };

  const activeProjectPathKey = normalizeProjectPathKey(project.path);
  return (
    <div
      id="projects-panel"
      className={cn(
        "flex h-full flex-col overflow-hidden rounded-lg border border-surface-300 dark:border-surface-700 bg-background shadow-md",
        className,
      )}
    >
      <div className="px-3 py-3">
        <p className="font-medium text-sm">{projectsT("chatHistory")}</p>
        <SearchInput
          className="mt-2"
          clearLabel={panelsT("clearSearch")}
          onValueChange={setSearchQuery}
          placeholder={projectsT("searchHistory")}
          value={searchQuery}
        />
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 px-2 pb-3">
          {worktrees.length > 0 || worktreesLoading ? (
            <section className="space-y-1">
              <div className="flex items-center gap-2 px-1 font-medium text-muted-foreground text-sm">
                <FolderTree className="size-3.5" />
                {worktreeT("worktrees")}
              </div>
              {worktrees.map((worktree) => {
                const isActiveWorktree =
                  normalizeProjectPathKey(worktree.path) ===
                  activeProjectPathKey;

                return (
                  <div
                    className={cn(
                      "group relative min-w-0 rounded-md border",
                      isActiveWorktree
                        ? "border-border bg-surface-50 dark:bg-surface-900"
                        : "border-transparent hover:bg-surface-50 dark:hover:bg-surface-900",
                    )}
                    key={worktree.path}
                  >
                    <button
                      className="w-full rounded-[inherit] px-3 py-2 text-left"
                      onClick={(event) => {
                        handleWorktreeSelect(worktree);
                        if (event.detail > 0) {
                          event.currentTarget.blur();
                        }
                      }}
                      type="button"
                    >
                      <div className="flex min-w-0 items-center gap-2 pr-9">
                        <FolderTree className="size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm leading-5">
                            {worktree.branch ?? worktreeT("detachedWorktree")}
                          </p>
                          <p className="truncate text-muted-foreground text-sm">
                            {worktree.path}
                          </p>
                        </div>
                      </div>
                    </button>
                    <div className="-translate-y-1/2 absolute top-1/2 right-2 flex gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
                      <Button
                        aria-label={worktreeT("removeNamedWorktree", {
                          name: worktree.branch ?? worktree.path,
                        })}
                        className="size-7 rounded-md p-0 text-muted-foreground hover:bg-muted hover:text-destructive"
                        onClick={(event) => {
                          event.stopPropagation();
                          setPendingRemoveWorktree(worktree);
                        }}
                        size="icon-sm"
                        title={worktreeT("removeWorktree")}
                        type="button"
                        variant="ghost"
                      >
                        <FolderX className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </section>
          ) : null}

          {homeChat && homeChatShown ? (
            <section aria-label={botsT("mainChat")}>
              {renderChatRow(
                homeChat,
                { disclosure: null, reserveDisclosureSpace: false },
                true,
              )}
            </section>
          ) : null}

          <section aria-label={homeChat ? botsT("otherChats") : undefined}>
            {homeChat ? (
              <h3 className="px-3 pb-1 font-medium text-muted-foreground text-xs">
                {botsT("otherChats")}
              </h3>
            ) : null}
            <ChatHistoryList
              chats={activeProjectChats}
              query={searchQuery}
              activeChatId={activeChatId}
              emptyLabel={
                search
                  ? projectsT("noMatchingChats")
                  : homeChat
                    ? botsT("noOtherChats")
                    : projectsT("noChatsForProject")
              }
              renderChat={(chat, options) => renderChatRow(chat, options)}
            />
          </section>
        </div>
      </ScrollArea>
      {pendingRemoveWorktree ? (
        <RemoveWorktreeDialog
          onClose={() => setPendingRemoveWorktree(null)}
          project={project}
          worktree={pendingRemoveWorktree}
        />
      ) : null}
    </div>
  );
};
