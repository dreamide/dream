import { FolderTree, FolderX } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SearchInput } from "@/components/ui/search-input";
import { cn } from "@/lib/utils";
import type {
  ChatConfig,
  ProjectConfig,
  ProjectGitWorktreeInfo,
} from "@/types/ide";
import { ChatHistoryList } from "./chat-history-list";
import { RemoveWorktreeDialog } from "./git-actions/remove-worktree-dialog";
import { byPinnedThenRecent, normalizeProjectPathKey } from "./ide-state";
import { useIdeStore } from "./ide-store";
import { ProjectChatRow } from "./project-chat-row";
import { projectResourceKey, useProjectResource } from "./project-resources";

type WorktreeRepoPaths = { mainWorktreePath: string; repoRoot: string };

/** The project's app-managed worktrees, read while the sidebar is shown. */
const useAppManagedWorktrees = (project: ProjectConfig, visible: boolean) => {
  const resource = useProjectResource(
    projectResourceKey("gitWorktrees", project.path, {}),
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
 * the Chats sidebar instead (chats/chats-sidebar.tsx).
 */
export const ProjectSidebar = ({
  inline = false,
  className,
  onChatSelect,
  project,
  visible = true,
}: {
  inline?: boolean;
  className?: string;
  onChatSelect?: () => void;
  project: ProjectConfig;
  /** Whether the sidebar is on screen; its worktrees are read only then. */
  visible?: boolean;
}) => {
  const projectsT = useTranslations("projects");
  const panelsT = useTranslations("panels");
  const worktreeT = useTranslations("worktrees");
  const allChats = useIdeStore((s) => s.chats);
  const projectUi = useIdeStore(
    (s) => s.projects.find((item) => item.id === project.id)?.ui ?? project.ui,
  );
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

  const activeProjectChats = useMemo<ChatConfig[]>(() => {
    return allChats
      .filter(
        (chat) => chat.deletedAt === null && chat.projectId === project.id,
      )
      .sort(byPinnedThenRecent);
  }, [allChats, project.id]);
  const search = searchQuery.trim().toLowerCase();

  const activeChatId = projectUi.activeChatId;

  const handleWorktreeSelect = useCallback(
    (worktree: ProjectGitWorktreeInfo) => {
      // Open it as a worktree project, so it gets the worktree footer and the
      // Complete worktree action, rather than as a plain folder.
      if (repoPaths) {
        void attachWorktreeProject(worktree, {
          ...repoPaths,
        });
      } else {
        addProject(worktree.path, {});
      }
      onChatSelect?.();
    },
    [addProject, attachWorktreeProject, onChatSelect, repoPaths],
  );

  const history = (
    <ChatHistoryList
      chats={activeProjectChats}
      query={searchQuery}
      activeChatId={activeChatId}
      emptyLabel={
        inline
          ? null
          : projectsT(search ? "noMatchingChats" : "noChatsForProject")
      }
      renderChat={(chat, options) => (
        <ProjectChatRow
          {...options}
          chat={chat}
          onSelect={onChatSelect}
          project={project}
        />
      )}
    />
  );
  if (inline)
    return (
      <div className="my-1 ms-4 border-s ps-2 empty:hidden">{history}</div>
    );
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

          <section>{history}</section>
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
