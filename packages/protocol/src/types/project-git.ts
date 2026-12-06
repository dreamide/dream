// A Project's git repository: status, branches, history, worktrees, pull requests.

export interface ProjectGitRevertFileResponse {
  filePath: string;
  reverted: true;
}

export interface ProjectGitRevertAllResponse {
  reverted: true;
}

/** What deleting a branch would cost, and what stands in its way. */
export interface ProjectGitBranchDeletePreview {
  baseBranch: string | null;
  blockedReason: ProjectGitBranchDeleteBlock | null;
  branch: string;
  /** The worktree that would have to go with the branch, if any. */
  checkedOutAt: string | null;
  /** Sent back as the confirmed head to delete an unmerged branch. */
  head: string | null;
  /** Commits that are in neither the base branch nor on any remote. */
  localOnlyCount: number | null;
  pullRequest: ProjectGitPullRequest | null;
  /** Commits not in the base branch; null when there is none to compare. */
  unmergedCount: number | null;
}

export interface ProjectGitBranchDeleteResponse
  extends ProjectGitBranchesResponse {
  deleted: string;
}

export interface ProjectGitBranchesResponse {
  branches: ProjectGitBranchEntry[];
  currentBranch: string | null;
  isRepo: boolean;
  repoRoot: string | null;
}

export interface ProjectGitCheckoutResponse extends ProjectGitBranchesResponse {
  created: boolean;
}

export interface ProjectGitCommitMessageResponse {
  commitMessage: string;
}

export interface ProjectGitCommitResponse {
  commitHash: string | null;
  commitMessage: string;
  committed: boolean;
  status: ProjectGitStatusResponse;
}

export interface ProjectGitCreatePrResponse {
  baseBranch: string;
  commit: ProjectGitCommitResponse | null;
  draft: boolean;
  headBranch: string;
  push: ProjectGitPushResponse | null;
  status: ProjectGitStatusResponse;
  title: string;
  url: string | null;
}

export interface ProjectGitCreateWorktreeResponse {
  baseRef: string | null;
  branch: string;
  mainWorktreePath: string;
  path: string;
  repoRoot: string;
}

/**
 * One file's diff. `parsedDiff` is the diff as `@pierre/diffs` parses it
 * (`FileDiffMetadata`), which a client names as `ParsedDiff`.
 */
export interface ProjectGitDiffResponse<ParsedDiff = unknown> {
  branch: string | null;
  diff: string;
  filePath: string;
  parsedDiff: ParsedDiff | null;
  previousPath: string | null;
  status: ProjectGitChangeStatus;
}

export interface ProjectGitLogResponse {
  commits: ProjectGitLogCommit[];
  hasMore: boolean;
}

export interface ProjectGitPullRequestDetailsResponse {
  baseBranch: string;
  commitMessage: string | null;
  description: string;
  headBranch: string;
  title: string;
}

export type ProjectGitPullResponse =
  | {
      /** Absent from older hosts, which only fast-forward. */
      status?: "pulled";
      commitCount: number;
      upstreamBranch: string;
      /** A merge commit joined local and remote work that had diverged. */
      merged?: boolean;
      /** Local work that had diverged was replayed on the remote branch. */
      rebased?: boolean;
      /**
       * The commits the pull brought in, newest first and capped like the push
       * preview, and the files they changed. Absent from older hosts.
       */
      commits?: ProjectGitPushPreviewCommit[];
      files?: ProjectGitStatusEntry[];
      truncated?: boolean;
    }
  | {
      /** The merge or rebase conflicted and was aborted; nothing changed. */
      status: "conflict";
      commitCount: 0;
      upstreamBranch: string;
      conflictingFiles: string[];
      /** The strategy that conflicted. Absent from older hosts, which merge. */
      strategy?: ProjectGitPullStrategy;
    };

export interface ProjectGitPushPreviewResponse {
  aheadCount: number;
  baseRef: string | null;
  behindCount: number;
  branch: string;
  commits: ProjectGitPushPreviewCommit[];
  remoteName: string | null;
  target: string;
  totalCommits: number;
  truncated: boolean;
  upstreamBranch: string | null;
}

export interface ProjectGitPushResponse {
  branch: string;
  commit: ProjectGitCommitResponse | null;
  pushed: boolean;
  status: ProjectGitStatusResponse;
  upstreamBranch: string | null;
}

export interface ProjectGitStatusResponse {
  addedLines: number;
  aheadCount: number;
  baseBranch: string | null;
  branch: string | null;
  changes: ProjectGitStatusEntry[];
  behindCount: number;
  fileCount: number;
  hasStagedChanges: boolean;
  hasUnstagedChanges: boolean;
  isRepo: boolean;
  remoteName: string | null;
  removedLines: number;
  repoRoot: string | null;
  stagedCount: number;
  unstagedCount: number;
  upstreamBranch: string | null;
}

export interface ProjectGitWorktreeCleanupResponse {
  branch: string | null;
  branchDeleted: boolean;
  branchDeleteError: string | null;
  path: string;
  pruned: boolean;
  removed: true;
}

export interface ProjectGitWorktreeCompareResponse {
  aheadCount: number;
  baseBranch: string;
  baseExistsLocally: boolean;
  behindCount: number;
  branch: string;
  commits: ProjectGitPushPreviewCommit[];
  compareRef: string;
  files: ProjectGitStatusEntry[];
  ghAvailable: boolean;
  mainBranch: string | null;
  mainClean: boolean;
  mainDirtyCount: number;
  mainInProgressOperation: boolean;
  mainWorktreePath: string;
  mergeBase: string | null;
  /** The branch's pull request, when GitHub knows of one (needs `gh`). */
  pullRequest: ProjectGitPullRequest | null;
  remoteName: string | null;
  totalCommits: number;
  truncated: boolean;
  upstreamBranch: string | null;
  worktreePath: string;
  worktreeStatus: ProjectGitStatusResponse;
}

export type ProjectGitWorktreeMergeResponse =
  | {
      baseBranch: string;
      branch: string;
      fastForward: boolean;
      mainWorktreePath: string;
      mergeCommit: string;
      previousMainBranch: string | null;
      status: "merged";
    }
  | {
      baseBranch: string;
      branch: string;
      conflictingFiles: string[];
      mainWorktreePath: string;
      previousMainBranch: string | null;
      status: "conflict";
    };

export interface ProjectGitWorktreesResponse {
  isRepo: boolean;
  mainWorktreePath: string | null;
  repoRoot: string | null;
  worktrees: ProjectGitWorktreeInfo[];
}

/** Why a listed branch cannot be deleted from where it is listed. */
export type ProjectGitBranchDeleteBlock = "base" | "current" | "main-checkout";

/** A pull request GitHub has for a branch, as `gh` reports it. */
export interface ProjectGitPullRequest {
  isDraft: boolean;
  mergedAt: string | null;
  number: number;
  state: "open" | "closed" | "merged";
  url: string;
}

export interface ProjectGitBranchEntry {
  /** The worktree that has the branch checked out, if any. */
  checkedOutAt: string | null;
  current: boolean;
  deleteBlockedReason: ProjectGitBranchDeleteBlock | null;
  name: string;
}

export interface ProjectGitStatusEntry {
  addedLines: number;
  path: string;
  previousPath: string | null;
  removedLines: number;
  staged: boolean;
  status: ProjectGitChangeStatus;
  unstaged: boolean;
}

export type ProjectGitChangeStatus =
  | "modified"
  | "added"
  | "renamed"
  | "copied"
  | "deleted"
  | "untracked";

export interface ProjectGitLogCommit {
  authorDate: string;
  authorEmail: string;
  authorName: string;
  hash: string;
  /** Parent hashes, first parent first; two or more for a merge. */
  parents: string[];
  refs: string[];
  shortHash: string;
  subject: string;
}

export interface ProjectGitPushPreviewCommit {
  authorDate: string;
  authorName: string;
  hash: string;
  shortHash: string;
  subject: string;
}

/** How a pull joins diverged work: merge, merge favouring a side, or rebase. */
export type ProjectGitPullStrategy = "merge" | "ours" | "theirs" | "rebase";

export interface ProjectGitWorktreeInfo {
  appManaged: boolean;
  bare: boolean;
  branch: string | null;
  commit: string | null;
  detached: boolean;
  locked: boolean;
  path: string;
  prunable: boolean;
}
