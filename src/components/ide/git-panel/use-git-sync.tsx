import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { getApiErrorMessage } from "@/lib/api-client";
import type {
  ProjectGitPulledResponse,
  ProjectGitPullResponse,
  ProjectGitPullStrategy,
} from "@/types/ide";
import { useIdeStore } from "../ide-store";

// Long enough to reach the toast's View changes action.
const PULL_TOAST_DURATION_MS = 8000;
/** Conflicting files a pull toast names before summing up the rest. */
const PULL_CONFLICT_FILES_SHOWN = 5;

/** The ways a conflicted pull toast offers to pull again. */
const PULL_RETRY_STRATEGIES = [
  {
    description: "pullKeepMineDescription",
    label: "pullKeepMine",
    strategy: "ours",
  },
  {
    description: "pullTakeTheirsDescription",
    label: "pullTakeTheirs",
    strategy: "theirs",
  },
  {
    description: "pullRebaseDescription",
    label: "pullRebase",
    strategy: "rebase",
  },
] as const satisfies readonly {
  description: string;
  label: string;
  strategy: ProjectGitPullStrategy;
}[];

type PullConflict = Extract<ProjectGitPullResponse, { status: "conflict" }>;

type GitTranslations = ReturnType<typeof useTranslations<"git">>;

const showConflict = (
  gitT: GitTranslations,
  result: PullConflict,
  strategy: ProjectGitPullStrategy,
  handlePull: (strategy: ProjectGitPullStrategy) => Promise<void>,
) => {
  const files = result.conflictingFiles;
  // Older hosts ignore the strategy and do not name one.
  const tried = result.strategy ?? strategy;
  const id = crypto.randomUUID();
  toast.error(
    gitT(tried === "rebase" ? "rebaseConflict" : "pullConflict", {
      target: result.upstreamBranch,
    }),
    {
      description: (
        <div className="space-y-2">
          {files.length > 0 ? (
            <div className="space-y-0.5">
              {files.slice(0, PULL_CONFLICT_FILES_SHOWN).map((file) => (
                <div className="truncate font-mono text-xs" key={file}>
                  {file}
                </div>
              ))}
              {files.length > PULL_CONFLICT_FILES_SHOWN ? (
                <div className="text-xs">
                  {gitT("moreFiles", {
                    count: files.length - PULL_CONFLICT_FILES_SHOWN,
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-1.5">
            {PULL_RETRY_STRATEGIES.filter(
              (retry) => retry.strategy !== tried,
            ).map((retry) => (
              <Button
                key={retry.strategy}
                onClick={() => {
                  toast.dismiss(id);
                  void handlePull(retry.strategy);
                }}
                size="sm"
                title={gitT(retry.description)}
                variant="outline"
              >
                {gitT(retry.label)}
              </Button>
            ))}
          </div>
        </div>
      ),
      duration: PULL_TOAST_DURATION_MS,
      id,
    },
  );
};

const showPullResult = (
  gitT: GitTranslations,
  result: ProjectGitPulledResponse,
  onViewChanges: () => void,
) => {
  const { commitCount, upstreamBranch } = result;
  if (commitCount === 0) {
    toast.success(gitT("alreadyUpToDate", { target: upstreamBranch }));
    return;
  }
  const title = gitT(
    result.rebased
      ? "rebasedFrom"
      : result.merged
        ? "mergedFrom"
        : "pulledFrom",
    {
      count: commitCount,
      target: upstreamBranch,
    },
  );
  // Older hosts answer with the count alone.
  if (!result.commits?.length && !result.files?.length) {
    toast.success(title);
    return;
  }
  const id = crypto.randomUUID();
  toast.success(title, {
    // A React element is rendered as-is, so the toast doesn't dismiss
    // itself on click the way a { label, onClick } action does.
    action: (
      <Button
        onClick={() => {
          toast.dismiss(id);
          onViewChanges();
        }}
        size="sm"
      >
        {gitT("viewChanges")}
      </Button>
    ),
    duration: PULL_TOAST_DURATION_MS,
    id,
  });
};

export const useGitSync = (projectId: string, gitBusy: boolean) => {
  const gitT = useTranslations("git");
  const [pullOpen, setPullOpen] = useState(false);
  // Kept after close, so the closing dialog keeps its contents.
  const [pullResult, setPullResult] = useState<ProjectGitPulledResponse | null>(
    null,
  );

  const handlePull = async (strategy: ProjectGitPullStrategy) => {
    const outcome = await useIdeStore
      .getState()
      .pullProject(projectId, { strategy });
    if (!outcome.ok) {
      toast.error(getApiErrorMessage(outcome.error, gitT("unableToPull")));
      return;
    }
    const { result } = outcome;
    if (result.status === "conflict") {
      showConflict(gitT, result, strategy, handlePull);
      return;
    }
    showPullResult(gitT, result, () => {
      setPullResult(result);
      setPullOpen(true);
    });
  };

  const handleSync = async (action: "fetch" | "pull") => {
    if (gitBusy) return;
    if (action === "pull") {
      await handlePull("merge");
      return;
    }
    const outcome = await useIdeStore.getState().fetchProject(projectId);
    if (outcome.ok) {
      toast.success(gitT("fetchedFrom", { target: outcome.result.remote }));
    } else {
      toast.error(getApiErrorMessage(outcome.error, gitT("unableToFetch")));
    }
  };

  return { handleSync, pullOpen, pullResult, setPullOpen };
};
