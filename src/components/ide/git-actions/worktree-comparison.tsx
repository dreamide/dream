import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import {
  ChevronDown,
  ChevronRight,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  Home,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type {
  ProjectGitDiffResponse,
  ProjectGitStatusEntry,
  ProjectGitWorktreeCompareResponse,
} from "@/types/ide";
import { ActionError } from "../action-error";
import {
  DIFF_RENDER_CHANGED_LINE_LIMIT,
  IdeDiffViewer,
  LargeDiffGuard,
} from "../diff-viewer";
import { MaterialFileIcon } from "../material-file-icon";
import { DialogMetricRow } from "./dialog-layout";
import { InfoLine } from "./info-line";
import { GitChangesDeltaSummary } from "./summary";

type DiffState =
  | { diff: ProjectGitDiffResponse; error: null }
  | { diff: null; error: string };

const CompareFileRow = ({
  baseRef,
  change,
  hostId,
  projectPath,
}: {
  baseRef: string | null;
  change: ProjectGitStatusEntry;
  /** The worktree's host (absent: the local host). */
  hostId?: string;
  projectPath: string;
}) => {
  const worktreeT = useTranslations("worktrees");
  const [expanded, setExpanded] = useState(false);
  const [forceRender, setForceRender] = useState(false);
  // An expanded row with no result is loading. Writing a loading state
  // here would invalidate the effect that owns the in-flight request.
  const [diffState, setDiffState] = useState<DiffState | null>(null);
  const { path, previousPath, status } = change;

  useEffect(() => {
    if (!expanded || diffState) return;
    const request = new AbortController();
    void (async () => {
      try {
        const diff = await apiClient.gitWorktreeCompareDiff(
          {
            baseRef,
            filePath: path,
            previousPath,
            projectPath,
            status,
          },
          { hostId: getProjectHostId({ hostId }), signal: request.signal },
        );
        if (!request.signal.aborted) {
          setDiffState({ diff, error: null });
        }
      } catch (error) {
        if (!request.signal.aborted) {
          setDiffState({
            diff: null,
            error: getApiErrorMessage(error, worktreeT("unableToLoadDiff")),
          });
        }
      }
    })();

    return () => request.abort();
  }, [
    baseRef,
    path,
    previousPath,
    status,
    diffState,
    expanded,
    hostId,
    projectPath,
    worktreeT,
  ]);

  const changedLineCount = change.addedLines + change.removedLines;
  const diffTooLarge =
    changedLineCount > DIFF_RENDER_CHANGED_LINE_LIMIT && !forceRender;

  return (
    <div className="border-surface-200 border-b last:border-b-0 dark:border-surface-800">
      <button
        aria-expanded={expanded}
        className="flex h-10 w-full items-center gap-2 px-3 text-left text-sm hover:bg-surface-100 dark:hover:bg-surface-800"
        onClick={() => {
          if (expanded && diffState?.error) setDiffState(null);
          setExpanded((value) => !value);
        }}
        type="button"
      >
        <MaterialFileIcon className="size-4 shrink-0" path={change.path} />
        <span className="min-w-0 flex-1 truncate font-mono text-xs">
          {change.path}
        </span>
        <span className="flex shrink-0 items-center gap-2 font-mono text-xs tabular-nums">
          <span className="font-medium text-emerald-600">
            +{change.addedLines}
          </span>
          <span className="font-medium text-rose-600">
            -{change.removedLines}
          </span>
        </span>
        <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
          {expanded ? (
            <ChevronDown className="size-4" />
          ) : (
            <ChevronRight className="size-4" />
          )}
        </span>
      </button>
      {expanded ? (
        <div className="border-surface-200 border-t bg-background text-xs dark:border-surface-800">
          {!diffState ? (
            <div className="flex items-center gap-2 px-4 py-3 text-muted-foreground">
              <Spinner className="size-4" />
            </div>
          ) : diffState.error ? (
            <div className="px-4 py-3">
              <ActionError error={diffState.error} />
            </div>
          ) : diffState.diff ? (
            <div className="overflow-x-hidden">
              {change.previousPath ? (
                <div className="border-surface-200 border-b px-4 py-2 text-muted-foreground dark:border-surface-800">
                  {`${change.previousPath} -> ${change.path}`}
                </div>
              ) : null}
              {diffTooLarge ? (
                <LargeDiffGuard
                  changedLineCount={changedLineCount}
                  onRenderAnyway={() => setForceRender(true)}
                />
              ) : diffState.diff.parsedDiff ? (
                <IdeDiffViewer
                  changedLineCount={changedLineCount}
                  className="min-w-0"
                  diffStyle="unified"
                  fileDiff={diffState.diff.parsedDiff}
                  largeDiffGuardEnabled={false}
                  wordWrap
                />
              ) : (
                <pre className="whitespace-pre-wrap break-words p-4 font-mono">
                  {diffState.diff.diff}
                </pre>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

type Comparison = { compare: ProjectGitWorktreeCompareResponse };

const CheckoutSummary = ({ compare }: Comparison) => {
  const commonT = useTranslations("common");
  const gitT = useTranslations("git");
  const worktreeT = useTranslations("worktrees");

  return (
    <>
      <div className="space-y-2">
        <DialogMetricRow
          icon={<GitBranch className="size-4" />}
          label={worktreeT("baseBranch")}
          value={<span className="text-foreground">{compare.baseBranch}</span>}
        />
        <DialogMetricRow
          icon={<GitCommitHorizontal className="size-4" />}
          label={gitT("commits")}
          value={
            <span className="text-foreground">
              {worktreeT("commitsAheadBehind", {
                ahead: compare.aheadCount,
                behind: compare.behindCount,
              })}
            </span>
          }
        />
        <DialogMetricRow
          icon={<FolderTree className="size-4" />}
          label={commonT("files")}
          value={<GitChangesDeltaSummary changes={compare.files} />}
        />
        <DialogMetricRow
          icon={<Home className="size-4" />}
          label={worktreeT("mainCheckout")}
          value={
            <span className="text-foreground">
              {compare.mainBranch ?? commonT("unknown")}
              <span
                className={cn(
                  "ml-2",
                  compare.mainClean
                    ? "text-muted-foreground"
                    : "text-amber-600 dark:text-amber-400",
                )}
              >
                {compare.mainClean
                  ? worktreeT("clean")
                  : worktreeT("dirtyFiles", {
                      count: compare.mainDirtyCount,
                    })}
              </span>
            </span>
          }
        />
      </div>

      <div className="space-y-1.5">
        {compare.mainBranch !== compare.baseBranch ? (
          <InfoLine>
            {worktreeT("mainWillSwitch", {
              from: compare.mainBranch ?? commonT("unknown"),
              to: compare.baseBranch,
            })}
          </InfoLine>
        ) : null}
        {!compare.baseExistsLocally ? (
          <InfoLine>
            {worktreeT("baseNotLocal", {
              base: compare.baseBranch,
            })}
          </InfoLine>
        ) : null}
        {compare.behindCount > 0 ? (
          <InfoLine>
            {worktreeT("behindBase", {
              base: compare.baseBranch,
              count: compare.behindCount,
            })}
          </InfoLine>
        ) : null}
      </div>
    </>
  );
};

const AheadCommits = ({ compare }: Comparison) => {
  const gitT = useTranslations("git");
  const format = useFormatter();

  if (!compare.commits.length) return null;
  return (
    <div className="overflow-hidden rounded-md border border-surface-200 bg-surface-50 dark:border-surface-800 dark:bg-surface-900">
      <div className="max-h-[10rem] divide-y divide-surface-200 overflow-y-auto dark:divide-surface-800">
        {compare.commits.map((commit) => (
          <div
            className="grid h-9 grid-cols-[auto_1fr_auto] items-center gap-3 px-3 text-sm"
            key={commit.hash || commit.shortHash}
          >
            <span className="font-mono text-muted-foreground text-xs">
              {commit.shortHash}
            </span>
            <span className="min-w-0 truncate text-foreground">
              {commit.subject || gitT("noSubject")}
            </span>
            <span className="text-muted-foreground text-xs">
              {Number.isNaN(new Date(commit.authorDate).getTime())
                ? ""
                : format.dateTime(new Date(commit.authorDate), {
                    day: "numeric",
                    month: "short",
                  })}
            </span>
          </div>
        ))}
      </div>
      {compare.truncated ? (
        <div className="border-surface-200 border-t px-3 py-2 text-muted-foreground text-xs dark:border-surface-800">
          {gitT("showingCommits", {
            shown: compare.commits.length,
            total: compare.totalCommits,
          })}
        </div>
      ) : null}
    </div>
  );
};

export const WorktreeComparison = ({
  compare,
  baseRef,
  hostId,
  projectPath,
}: Comparison & {
  baseRef: string | null;
  hostId?: string;
  projectPath: string;
}) => (
  <>
    <CheckoutSummary compare={compare} />
    <AheadCommits compare={compare} />
    {compare.files.length > 0 ? (
      <div className="overflow-hidden rounded-md border border-surface-200 bg-surface-50 dark:border-surface-800 dark:bg-surface-900">
        <div className="max-h-[18rem] overflow-y-auto">
          {compare.files.map((change) => (
            <CompareFileRow
              baseRef={baseRef}
              change={change}
              hostId={hostId}
              key={JSON.stringify([
                hostId,
                projectPath,
                baseRef,
                change.status,
                change.previousPath,
                change.path,
              ])}
              projectPath={projectPath}
            />
          ))}
        </div>
      </div>
    ) : null}
  </>
);
