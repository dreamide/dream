import {
  ArrowDown,
  ArrowUp,
  Download,
  ExternalLink,
  FolderX,
  GitCommitHorizontal,
  GitMerge,
  History,
  UploadCloud,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { lazy, memo, Suspense, useCallback, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { useProjectGitStatus } from "@/hooks/use-project-git-status";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import type { ProjectConfig, ProjectWorktreeInfo } from "@/types/ide";
import {
  type BranchActions,
  getBranchActions,
} from "../git-actions/branch-actions";
import { PullDialog } from "../git-actions/pull-dialog";
import { PushDialog } from "../git-actions/push-dialog";
import { GitMenuDeltaSummary } from "../git-actions/summary";
import type { WorktreeDialogAction } from "../git-actions/worktree-action-dialog";
import { useIdeStore } from "../ide-store";
import { SourceControlIcon } from "../source-control-icon";
import { useShowGitPanel } from "./show-git-panel";
import { useGitSync } from "./use-git-sync";

const WorktreeActionDialog = lazy(() =>
  import("../git-actions/worktree-action-dialog").then((module) => ({
    default: module.WorktreeActionDialog,
  })),
);

type WorktreeProject = ProjectConfig & { worktree: ProjectWorktreeInfo };

/** A commit count on the right of a git menu item, e.g. "↑ 2". */
const MenuCommitCount = ({
  count,
  direction,
}: {
  count: number;
  direction: "ahead" | "behind";
}) => {
  if (count === 0) return null;
  const Arrow = direction === "ahead" ? ArrowUp : ArrowDown;
  return (
    <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 font-mono text-muted-foreground text-xs tabular-nums group-focus/dropdown-menu-item:text-accent-foreground">
      <Arrow className="size-3" />
      {count}
    </span>
  );
};

const SyncMenuItems = ({
  actions,
  syncing,
  handleSync,
}: {
  actions: BranchActions;
  syncing: "fetch" | "pull" | null;
  handleSync: (action: "fetch" | "pull") => Promise<void>;
}) => {
  const gitT = useTranslations("git");
  return (
    <>
      <DropdownMenuItem
        disabled={!actions.fetch.enabled}
        onClick={() => void handleSync("fetch")}
      >
        {syncing === "fetch" ? (
          <Spinner className="size-4" />
        ) : (
          <Download className="size-4" />
        )}
        {gitT("fetch")}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={!actions.pull.enabled}
        onClick={() => void handleSync("pull")}
      >
        {syncing === "pull" ? (
          <Spinner className="size-4" />
        ) : (
          <ArrowDown className="size-4" />
        )}
        {gitT("pull")}
        <MenuCommitCount count={actions.pull.behindCount} direction="behind" />
      </DropdownMenuItem>
    </>
  );
};

/**
 * The chat footer's git menu (commit, push, sync, finish a worktree), with
 * pending line and commit counts beside its items.
 */
const GitFooterActionsImpl = ({
  active,
  project,
}: {
  /** Whether the project's workspace is on screen. */
  active: boolean;
  project: ProjectConfig;
}) => {
  const gitT = useTranslations("git");
  const worktreeT = useTranslations("worktrees");
  const projectId = project.id;
  const projectPath = project.path;
  const worktreeProject = project.worktree
    ? (project as WorktreeProject)
    : null;
  // Full detail: the upstream and ahead/behind counts are only in a full read.
  const { status } = useProjectGitStatus(projectPath, {
    active,
    detail: "full",
  });
  const gitRefreshKey = useIdeStore(
    (s) => s.projectGitRefreshKeys[projectId] ?? 0,
  );
  // The git write running for this project, from any surface.
  const gitWrite = useIdeStore((s) => s.gitWriteByProject[projectId] ?? null);
  const openExternalUrl = useIdeStore((s) => s.openExternalUrl);
  const showGitPanel = useShowGitPanel(projectId);
  const [openingRepository, setOpeningRepository] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [worktreeDialogOpen, setWorktreeDialogOpen] = useState(false);
  const [worktreeDialogMounted, setWorktreeDialogMounted] = useState(false);
  // Kept after close, so a closing dialog does not switch modes mid-animation.
  const [worktreeAction, setWorktreeAction] =
    useState<WorktreeDialogAction>("merge");

  const gitBusy = gitWrite !== null;
  const syncing = gitWrite === "fetch" || gitWrite === "pull" ? gitWrite : null;

  const { handleSync, pullOpen, pullResult, setPullOpen } = useGitSync(
    projectId,
    gitBusy,
  );

  const handleOpenRepository = async () => {
    if (openingRepository) return;
    setOpeningRepository(true);
    try {
      const { url } = await apiClient.gitRemoteUrl({ projectPath }, {});
      openExternalUrl(url);
    } catch (error) {
      toast.error(getApiErrorMessage(error, gitT("unableToOpenRepository")));
    } finally {
      setOpeningRepository(false);
    }
  };

  const openWorktreeDialog = useCallback((action: WorktreeDialogAction) => {
    setWorktreeAction(action);
    setWorktreeDialogMounted(true);
    setWorktreeDialogOpen(true);
  }, []);

  if (!status?.isRepo) {
    return null;
  }

  const actions = getBranchActions({
    status,
    worktree: worktreeProject?.worktree ?? null,
    writeRunning: gitBusy,
  });

  const menu = (
    <DropdownMenuContent align="end" className="w-56" side="top">
      <DropdownMenuItem
        disabled={!actions.commit.enabled}
        onClick={() => showGitPanel("changes", { focusCommitMessage: true })}
      >
        <GitCommitHorizontal className="size-4" />
        {gitT("commit")}
        <GitMenuDeltaSummary status={status} />
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={!actions.push.enabled}
        onClick={() => setPushOpen(true)}
      >
        <UploadCloud className="size-4" />
        {actions.push.publish ? gitT("publishBranch") : gitT("push")}
        <MenuCommitCount count={actions.push.aheadCount} direction="ahead" />
      </DropdownMenuItem>
      <SyncMenuItems
        actions={actions}
        syncing={syncing}
        handleSync={handleSync}
      />
      {actions.worktree ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!actions.worktree.enabled}
            onClick={() => openWorktreeDialog("merge")}
          >
            <GitMerge className="size-4" />
            {actions.worktree.mergeBase
              ? worktreeT("mergeInto", { base: actions.worktree.mergeBase })
              : worktreeT("merge")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!actions.worktree.enabled}
            onClick={() => openWorktreeDialog("remove")}
            variant="destructive"
          >
            <FolderX className="size-4" />
            {worktreeT("removeWorktree")}
          </DropdownMenuItem>
        </>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => showGitPanel("log")}>
        <History className="size-4" />
        {gitT("viewHistory")}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={!status.remoteName || openingRepository}
        onClick={() => void handleOpenRepository()}
      >
        {openingRepository ? (
          <Spinner className="size-4" />
        ) : (
          <ExternalLink className="size-4" />
        )}
        {gitT("openRepository")}
      </DropdownMenuItem>
    </DropdownMenuContent>
  );

  // A highlighted trigger is tinted like the sidebar's accented buttons.
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={gitT("gitActions")}
              className={
                actions.highlighted ? undefined : "text-muted-foreground"
              }
              size="icon-sm"
              title={gitT("gitActions")}
              variant={actions.highlighted ? "accent-subtle" : "ghost"}
            />
          }
        >
          {gitBusy ? (
            <Spinner className="size-3.5" />
          ) : (
            <SourceControlIcon className="size-3.5" />
          )}
        </DropdownMenuTrigger>
        {menu}
      </DropdownMenu>

      {pushOpen ? (
        <PushDialog
          branch={status.branch}
          canPush={actions.push.enabled}
          onOpenChange={setPushOpen}
          open
          projectId={projectId}
          projectPath={projectPath}
          refreshToken={gitRefreshKey}
          status={status}
        />
      ) : null}
      <PullDialog
        onOpenChange={setPullOpen}
        open={pullOpen}
        result={pullResult}
      />
      {worktreeProject && (worktreeDialogOpen || worktreeDialogMounted) ? (
        <Suspense fallback={null}>
          <WorktreeActionDialog
            action={worktreeAction}
            onOpenChange={setWorktreeDialogOpen}
            open={worktreeDialogOpen}
            project={worktreeProject}
          />
        </Suspense>
      ) : null}
    </>
  );
};

export const GitFooterActions = memo(GitFooterActionsImpl);
GitFooterActions.displayName = "GitFooterActions";
