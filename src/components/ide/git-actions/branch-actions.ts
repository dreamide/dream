import type { ProjectGitStatusResponse } from "@/types/ide";
import { getStatusFileCount } from "./utils";

/**
 * The Project git writes a branch offers, each enabled or not. Several are
 * offered at once; the menu lists them all rather than one next step.
 */
export interface BranchActions {
  /** Commit the changed files. */
  commit: { enabled: boolean; fileCount: number };
  /** Push commits ahead of the upstream, or publish a branch that has none. */
  push: { enabled: boolean; publish: boolean; aheadCount: number };
  fetch: { enabled: boolean };
  /** Pull from the upstream. */
  pull: { enabled: boolean; behindCount: number };
  /** Merge a worktree into its base or remove it; null for a branch that is not a worktree. */
  worktree: { enabled: boolean; mergeBase: string | null } | null;
  /** Something is ready to commit or push and no git write runs. */
  highlighted: boolean;
}

export const getBranchActions = ({
  status,
  worktree,
  writeRunning,
}: {
  /** A full status read: the upstream and ahead and behind counts are only in one. */
  status: ProjectGitStatusResponse;
  /** Set for a worktree project: the ref it was created from, if known. */
  worktree: { baseRef: string | null } | null;
  /** A git write runs for the project; no other may start. */
  writeRunning: boolean;
}): BranchActions => {
  const fileCount = getStatusFileCount(status);
  const hasChanges = fileCount > 0;
  const hasRemote = Boolean(status.remoteName);
  const upstream = Boolean(status.upstreamBranch);
  // A branch with an upstream pushes its commits ahead; one without is
  // published, when there is a remote to publish to.
  const canPush = upstream ? status.aheadCount > 0 : hasRemote;

  return {
    commit: { enabled: hasChanges && !writeRunning, fileCount },
    push: {
      aheadCount: upstream ? status.aheadCount : 0,
      enabled: canPush && !writeRunning,
      publish: !upstream,
    },
    fetch: { enabled: hasRemote && !writeRunning },
    pull: {
      behindCount: upstream ? status.behindCount : 0,
      enabled: upstream && !writeRunning,
    },
    worktree: worktree
      ? {
          enabled: !writeRunning,
          mergeBase: worktree.baseRef ?? status.baseBranch ?? null,
        }
      : null,
    highlighted: !writeRunning && (hasChanges || canPush),
  };
};
