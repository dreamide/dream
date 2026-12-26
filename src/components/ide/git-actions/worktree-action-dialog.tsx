import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import {
  AlertTriangle,
  CheckCircle2,
  FolderX,
  GitCommitHorizontal,
  GitMerge,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useMemo } from "react";
import { settingsForHost } from "@/components/ide/store/host-preferences";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { getApiErrorMessage } from "@/lib/api-client";
import { getDefaultGitGenerationModelSelection } from "@/lib/ide-defaults";
import { cn } from "@/lib/utils";
import type { ProjectConfig, ProjectWorktreeInfo } from "@/types/ide";
import { ActionError } from "../action-error";
import { useIdeStore } from "../ide-store";
import {
  BranchDeleteSummary,
  branchDeleteBlockedKey,
} from "./branch-delete-summary";
import { CommitDialog } from "./commit-dialog";
import { GitDialogHeader } from "./dialog-layout";
import { InfoLine } from "./info-line";
import { WorktreeComparison } from "./worktree-comparison";
import {
  useWorktreeFinish,
  type WorktreeMergeBlock,
  type WorktreeMerged,
} from "./worktree-finish";

type WorktreeProject = ProjectConfig & { worktree: ProjectWorktreeInfo };
/** Which worktree action the dialog performs. */
export type WorktreeDialogAction = "merge" | "remove";
const MAX_DIRTY_FILES_SHOWN = 8;
const MergeResultLine = ({ result }: { result: WorktreeMerged }) => {
  const worktreeT = useTranslations("worktrees");
  return (
    <div className="flex items-start gap-2">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" />
      <div className="space-y-1">
        <div>
          {result.fastForward
            ? worktreeT("mergedFastForward", {
                base: result.baseBranch,
                branch: result.branch,
              })
            : worktreeT("mergedWithCommit", {
                base: result.baseBranch,
                branch: result.branch,
                hash: result.mergeCommit.slice(0, 7),
              })}
        </div>
        {result.previousMainBranch !== result.baseBranch ? (
          <div className="text-muted-foreground text-xs">
            {worktreeT("mainNowOn", { base: result.baseBranch })}
          </div>
        ) : null}
      </div>
    </div>
  );
};

/** Why the branch cannot be merged now, in words. */
const useMergeBlockText = (block: WorktreeMergeBlock | null) => {
  const commonT = useTranslations("common");
  const worktreeT = useTranslations("worktrees");
  if (!block) return null;
  switch (block.kind) {
    case "nothingToMerge":
      return worktreeT("nothingToMerge", { base: block.base });
    case "unrelatedHistories":
      return worktreeT("unrelatedHistories", { base: block.base });
    case "mainOperationInProgress":
      return worktreeT("mainOperationInProgress");
    case "mainWorktreeDirty":
      return worktreeT("mainWorktreeDirty", {
        branch: block.branch ?? commonT("unknown"),
        count: block.count,
      });
  }
};

type FinishState = ReturnType<typeof useWorktreeFinish>;
type ResultProps = FinishState & { close: () => void };

const RemovalResult = ({ snapshot, finish, close }: ResultProps) => {
  const commonT = useTranslations("common");
  const worktreeT = useTranslations("worktrees");

  const { removal, merged: mergeResult } = snapshot;
  const cleanupResult = removal?.ok ? removal.result : null;
  const cleanupError =
    removal && !removal.ok
      ? getApiErrorMessage(removal.error, worktreeT("unableToRemove"))
      : null;

  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-md border border-surface-200 bg-surface-50 px-3 py-3 text-sm dark:border-surface-800 dark:bg-surface-900">
        {mergeResult ? <MergeResultLine result={mergeResult} /> : null}
        {cleanupResult ? (
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" />
            <div className="space-y-1">
              <div>{worktreeT("worktreeRemoved")}</div>
              {cleanupResult.branch ? (
                <div className="text-muted-foreground text-xs">
                  {cleanupResult.branchDeleted
                    ? worktreeT("branchDeleted", {
                        branch: cleanupResult.branch,
                      })
                    : cleanupResult.branchDeleteError
                      ? worktreeT("branchDeleteFailed", {
                          branch: cleanupResult.branch,
                          error: cleanupResult.branchDeleteError,
                        })
                      : worktreeT("branchKept", {
                          branch: cleanupResult.branch,
                        })}
                </div>
              ) : null}
            </div>
          </div>
        ) : cleanupError ? (
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
            <div className="space-y-2">
              <div>{worktreeT("cleanupFailed")}</div>
              <div className="text-destructive text-xs">{cleanupError}</div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex justify-end gap-2">
        {cleanupError ? (
          <>
            <Button onClick={close} type="button" variant="ghost">
              {commonT("close")}
            </Button>
            <Button onClick={() => void finish.retryRemoval()} type="button">
              {worktreeT("retryRemoval")}
            </Button>
          </>
        ) : (
          <Button onClick={close} type="button">
            {worktreeT("done")}
          </Button>
        )}
      </div>
    </div>
  );
};

const AfterMerge = ({
  snapshot,
  finish,
  close,
  mergeResult,
}: ResultProps & { mergeResult: WorktreeMerged }) => {
  const worktreeT = useTranslations("worktrees");

  const isDirty = snapshot.uncommittedCount > 0;
  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-md border border-surface-200 bg-surface-50 px-3 py-3 text-sm dark:border-surface-800 dark:bg-surface-900">
        <MergeResultLine result={mergeResult} />
      </div>
      {isDirty ? (
        <InfoLine>{worktreeT("uncommittedStay")}</InfoLine>
      ) : (
        <p className="text-muted-foreground text-sm">
          {worktreeT("removeAfterMergeDescription", {
            branch: mergeResult.branch,
          })}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={close} type="button" variant="ghost">
          {worktreeT("keepWorktree")}
        </Button>
        {isDirty ? null : (
          <Button
            onClick={() => void finish.removeAfterMerge()}
            type="button"
            variant="destructive"
          >
            {worktreeT("removeWorktreeAndBranch")}
          </Button>
        )}
      </div>
    </div>
  );
};

const RemovalOptions = ({
  finish,
  snapshot,
  branch,
}: FinishState & { branch: WorktreeProject["worktree"]["branch"] }) => {
  const branchT = useTranslations("branches");
  const worktreeT = useTranslations("worktrees");

  const {
    branchBlocked,
    branchPreview,
    deleteBranch: alsoDeleteBranch,
    compare,
    unmergedCommits,
  } = snapshot;
  return (
    <div className="space-y-1.5">
      <p className="text-muted-foreground text-sm">
        {worktreeT("removeWorktreeSummary")}
      </p>
      <label
        className="flex cursor-pointer items-center gap-2 pt-1 text-xs"
        htmlFor="worktree-action-delete-branch"
      >
        <Checkbox
          checked={alsoDeleteBranch}
          id="worktree-action-delete-branch"
          onCheckedChange={(checked) =>
            finish.setDeleteBranch(checked === true)
          }
        />
        <span className="min-w-0 break-all">
          {worktreeT("alsoDeleteBranch", {
            branch: branch,
          })}
        </span>
      </label>
      {alsoDeleteBranch && branchPreview.loading ? (
        <Spinner className="size-4 text-muted-foreground" />
      ) : null}
      {alsoDeleteBranch && branchPreview.error ? (
        <ActionError error={branchPreview.error} />
      ) : null}
      {branchBlocked ? (
        <InfoLine tone="warning">
          {branchT(branchDeleteBlockedKey(branchBlocked))}
        </InfoLine>
      ) : null}
      {alsoDeleteBranch && branchPreview.preview ? (
        <BranchDeleteSummary preview={branchPreview.preview} />
      ) : null}
      {!alsoDeleteBranch && compare && unmergedCommits > 0 ? (
        <InfoLine>
          {worktreeT("unmergedCommitsKept", {
            base: compare.baseBranch,
            branch: branch,
            count: unmergedCommits,
          })}
        </InfoLine>
      ) : null}
    </div>
  );
};

const UncommittedChanges = ({
  snapshot,
  finish,
  isMerge,
}: FinishState & { isMerge: boolean }) => {
  const worktreeT = useTranslations("worktrees");

  const {
    uncommitted: dirtyChanges,
    uncommittedCount: dirtyCount,
    discardUncommitted,
  } = snapshot;
  if (!dirtyCount) return null;
  return (
    <div className="space-y-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-3 text-sm dark:border-amber-900 dark:bg-amber-950/40">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="font-medium">
            {worktreeT("uncommittedChanges", {
              count: dirtyCount,
            })}
          </div>
          <ul className="space-y-0.5 font-mono text-xs text-muted-foreground">
            {dirtyChanges.slice(0, MAX_DIRTY_FILES_SHOWN).map((change) => (
              <li className="truncate" key={change.path}>
                {change.path}
              </li>
            ))}
            {dirtyChanges.length > MAX_DIRTY_FILES_SHOWN ? (
              <li>
                {worktreeT("andMoreFiles", {
                  count: dirtyChanges.length - MAX_DIRTY_FILES_SHOWN,
                })}
              </li>
            ) : null}
          </ul>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {isMerge ? (
          <InfoLine>{worktreeT("uncommittedStay")}</InfoLine>
        ) : (
          <label
            className="flex cursor-pointer items-center gap-2 text-xs"
            htmlFor="worktree-action-discard"
          >
            <Checkbox
              checked={discardUncommitted}
              id="worktree-action-discard"
              onCheckedChange={(checked) =>
                finish.setDiscardUncommitted(checked === true)
              }
            />
            <span>{worktreeT("discardUncommitted")}</span>
          </label>
        )}
        <Button
          className="h-7 px-2 text-xs"
          onClick={() => finish.startCommit()}
          size="sm"
          type="button"
          variant="outline"
        >
          <GitCommitHorizontal className="size-3.5" />
          {worktreeT("commitChangesFirst")}
        </Button>
      </div>
      {!isMerge && discardUncommitted ? (
        <InfoLine tone="warning">{worktreeT("discardWarning")}</InfoLine>
      ) : null}
    </div>
  );
};

const MergeWarnings = ({
  snapshot,
  isMerge,
}: Pick<FinishState, "snapshot"> & { isMerge: boolean }) => {
  const worktreeT = useTranslations("worktrees");
  const mergeDisabledReason = useMergeBlockText(snapshot.mergeBlock);

  const { mergeFailure } = snapshot;
  const error = !mergeFailure
    ? null
    : mergeFailure.kind === "conflict"
      ? worktreeT("mergeConflict", { base: mergeFailure.baseBranch })
      : getApiErrorMessage(mergeFailure.error, worktreeT("unableToMerge"));
  const conflictingFiles =
    mergeFailure?.kind === "conflict" ? mergeFailure.files : [];

  return (
    <>
      {isMerge && mergeDisabledReason ? (
        <InfoLine tone="warning">{mergeDisabledReason}</InfoLine>
      ) : null}
      {conflictingFiles.length > 0 ? (
        <div className="space-y-2 rounded-md border border-destructive-border bg-destructive-surface-muted px-3 py-2 text-sm">
          <div className="text-destructive">{error}</div>
          <div className="font-medium text-xs">
            {worktreeT("conflictingFiles")}
          </div>
          <ul className="space-y-0.5 font-mono text-xs">
            {conflictingFiles.map((file) => (
              <li className="truncate" key={file}>
                {file}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <ActionError announce error={error} />
      )}
    </>
  );
};

const ConfirmAction = ({
  finish,
  snapshot,
  project,
  isMerge,
  mergeLabel,
  onOpenChange,
}: FinishState & {
  project: WorktreeProject;
  isMerge: boolean;
  mergeLabel: string;
  onOpenChange: (open: boolean) => void;
}) => {
  const commonT = useTranslations("common");
  const worktreeT = useTranslations("worktrees");

  const {
    canMerge,
    canRemove,
    compare,
    compareError,
    compareLoading,
    deleteBranch: alsoDeleteBranch,
  } = snapshot;
  const compareErrorText = compareError
    ? getApiErrorMessage(compareError, worktreeT("unableToCompare"))
    : null;
  const primaryDisabled = isMerge ? !canMerge : !canRemove;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
        {!isMerge ? (
          <RemovalOptions
            branch={project.worktree.branch}
            finish={finish}
            snapshot={snapshot}
          />
        ) : null}
        {compareLoading && !compare ? (
          <div className="flex items-center gap-2 py-4 text-muted-foreground text-sm">
            <Spinner className="size-4" />
          </div>
        ) : null}
        {compareErrorText ? <ActionError error={compareErrorText} /> : null}

        {isMerge && compare ? (
          <WorktreeComparison
            compare={compare}
            baseRef={project.worktree.baseRef}
            hostId={project.hostId}
            projectPath={project.path}
          />
        ) : null}

        <UncommittedChanges
          finish={finish}
          snapshot={snapshot}
          isMerge={isMerge}
        />
        <MergeWarnings isMerge={isMerge} snapshot={snapshot} />
      </div>

      <div className="flex shrink-0 justify-end gap-2">
        <Button
          onClick={() => onOpenChange(false)}
          type="button"
          variant="ghost"
        >
          {commonT("cancel")}
        </Button>
        <Button
          className="min-w-36"
          disabled={primaryDisabled}
          onClick={() => void (isMerge ? finish.merge() : finish.remove())}
          type="button"
          variant={isMerge ? "default" : "destructive"}
        >
          {isMerge
            ? mergeLabel
            : alsoDeleteBranch
              ? worktreeT("removeWorktreeAndBranch")
              : worktreeT("removeWorktree")}
        </Button>
      </div>
    </div>
  );
};

const WorktreeCommit = ({
  project,
  finish,
  snapshot,
}: FinishState & { project: WorktreeProject }) => {
  const settings = useIdeStore((s) =>
    settingsForHost(s, getProjectHostId(project)),
  );
  const { model, modelSpeed, provider, reasoningEffort } = useMemo(
    () => getDefaultGitGenerationModelSelection(settings),
    [settings],
  );

  return (
    <CommitDialog
      branch={project.worktree.branch}
      model={model}
      modelSpeed={modelSpeed}
      onCompleted={() => finish.commitCompleted()}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          finish.endCommit();
        }
      }}
      open
      projectId={project.id}
      projectPath={project.path}
      provider={provider}
      reasoningEffort={reasoningEffort}
      status={snapshot.status}
    />
  );
};

/**
 * Merges a worktree's branch into its base branch in the main checkout, or
 * removes the worktree. Opened from the Git actions menu of a worktree
 * project. The flow is worktree-finish.ts's; this shows it, and forgets the
 * worktree only as the dialog closes, after showing the outcome.
 */
export const WorktreeActionDialog = ({
  action,
  onOpenChange,
  open,
  project,
}: {
  action: WorktreeDialogAction;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  project: WorktreeProject;
}) => {
  const worktreeT = useTranslations("worktrees");
  const { finish, snapshot } = useWorktreeFinish(
    {
      baseRef: project.worktree.baseRef,
      branch: project.worktree.branch,
      hostId: project.hostId,
      mainWorktreePath: project.worktree.mainWorktreePath,
      path: project.path,
      projectId: project.id,
    },
    { open },
  );

  const { phase, merged: mergeResult, compare } = snapshot;
  // Closing after a removal is when the app forgets the worktree.
  const close = useCallback(() => {
    onOpenChange(false);
    finish.finish();
  }, [finish, onOpenChange]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) {
        onOpenChange(true);
        return;
      }
      if (phase === "working") {
        return;
      }
      close();
    },
    [close, onOpenChange, phase],
  );

  if (phase === "commit") {
    return (
      <WorktreeCommit project={project} finish={finish} snapshot={snapshot} />
    );
  }
  const isMerge = action === "merge";
  const baseBranch = compare?.baseBranch ?? null;
  const mergeLabel = baseBranch
    ? worktreeT("mergeInto", { base: baseBranch })
    : worktreeT("merge");
  // A merge under way, or a removal (on its own or after a merge).
  const workingLabel =
    isMerge && !mergeResult
      ? worktreeT("merging", { base: baseBranch ?? "" })
      : worktreeT("removingWorktree");

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent
        className={cn(
          "flex max-h-[85vh] flex-col gap-5",
          isMerge ? "sm:max-w-2xl" : "sm:max-w-lg",
        )}
      >
        <GitDialogHeader
          icon={isMerge ? <GitMerge /> : <FolderX />}
          subtitle={
            isMerge && baseBranch
              ? `${project.worktree.branch} -> ${baseBranch}`
              : project.worktree.branch
          }
          title={isMerge ? mergeLabel : worktreeT("removeWorktree")}
        />

        {phase === "working" ? (
          <div className="flex items-center gap-3 py-6 text-muted-foreground text-sm">
            <Spinner className="size-4" />
            <span>{workingLabel}</span>
          </div>
        ) : phase === "merged" && mergeResult ? (
          <AfterMerge
            close={close}
            finish={finish}
            mergeResult={mergeResult}
            snapshot={snapshot}
          />
        ) : phase === "done" ? (
          <RemovalResult close={close} finish={finish} snapshot={snapshot} />
        ) : (
          <ConfirmAction
            finish={finish}
            snapshot={snapshot}
            isMerge={isMerge}
            mergeLabel={mergeLabel}
            project={project}
            onOpenChange={onOpenChange}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
