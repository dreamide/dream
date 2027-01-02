import assert from "node:assert/strict";
import { test } from "vitest";
import type { ProjectGitStatusResponse } from "@/types/ide";
import { getBranchActions } from "./branch-actions";

const status = (
  overrides: Partial<ProjectGitStatusResponse> = {},
): ProjectGitStatusResponse => ({
  addedLines: 0,
  aheadCount: 0,
  baseBranch: "main",
  behindCount: 0,
  branch: "feature",
  changes: [],
  fileCount: 0,
  hasStagedChanges: false,
  hasUnstagedChanges: false,
  isRepo: true,
  remoteName: "origin",
  removedLines: 0,
  repoRoot: "/repo",
  stagedCount: 0,
  unstagedCount: 0,
  upstreamBranch: "origin/feature",
  ...overrides,
});

const actions = ({
  worktree = null,
  writeRunning = false,
  ...overrides
}: Partial<ProjectGitStatusResponse> & {
  worktree?: { baseRef: string | null } | null;
  writeRunning?: boolean;
} = {}) =>
  getBranchActions({
    status: status(overrides),
    worktree,
    writeRunning,
  });

test("a level, clean branch offers sync, nothing to commit or push", () => {
  const result = actions();
  assert.deepEqual(result.commit, { enabled: false, fileCount: 0 });
  assert.deepEqual(result.push, {
    aheadCount: 0,
    enabled: false,
    publish: false,
  });
  assert.equal(result.fetch.enabled, true);
  assert.deepEqual(result.pull, { behindCount: 0, enabled: true });
  assert.equal(result.worktree, null);
  assert.equal(result.highlighted, false);
});

test("changed files and commits ahead highlight the trigger", () => {
  const changed = actions({ fileCount: 2 });
  assert.deepEqual(changed.commit, { enabled: true, fileCount: 2 });
  assert.equal(changed.highlighted, true);

  const ahead = actions({ aheadCount: 3, behindCount: 1 });
  assert.deepEqual(ahead.push, {
    aheadCount: 3,
    enabled: true,
    publish: false,
  });
  assert.deepEqual(ahead.pull, { behindCount: 1, enabled: true });
  assert.equal(ahead.highlighted, true);
});

test("a branch without an upstream is published to its remote", () => {
  const result = actions({
    aheadCount: 4,
    behindCount: 2,
    upstreamBranch: null,
  });
  // Counts are against an upstream; there is none.
  assert.deepEqual(result.push, {
    aheadCount: 0,
    enabled: true,
    publish: true,
  });
  assert.deepEqual(result.pull, { behindCount: 0, enabled: false });
  assert.equal(result.fetch.enabled, true);
  assert.equal(result.highlighted, true);
});

test("a worktree with no remote merges into its base; nothing goes to a remote", () => {
  const local = { remoteName: null, upstreamBranch: null };
  const result = actions({ ...local, worktree: { baseRef: "develop" } });
  assert.deepEqual(result.worktree, { enabled: true, mergeBase: "develop" });
  assert.equal(result.push.enabled, false);
  assert.equal(result.fetch.enabled, false);
  assert.equal(result.pull.enabled, false);
  assert.equal(result.highlighted, false);

  // Without a recorded base ref, the repository's base branch.
  assert.deepEqual(
    actions({ ...local, worktree: { baseRef: null } }).worktree,
    {
      enabled: true,
      mergeBase: "main",
    },
  );
  assert.deepEqual(
    actions({ ...local, baseBranch: null, worktree: { baseRef: null } })
      .worktree,
    { enabled: true, mergeBase: null },
  );
});

test("without a base branch or a HEAD branch the other actions are unchanged", () => {
  for (const branch of ["main", "feature", null]) {
    const result = actions({ baseBranch: null, branch, fileCount: 1 });
    assert.equal(result.commit.enabled, true);
    assert.equal(result.fetch.enabled, true);
    assert.equal(result.highlighted, true);
  }
});

test("a running git write disables every write and the highlight", () => {
  const result = actions({
    aheadCount: 2,
    fileCount: 3,
    worktree: { baseRef: "main" },
    writeRunning: true,
  });
  assert.equal(result.commit.enabled, false);
  assert.equal(result.push.enabled, false);
  assert.equal(result.fetch.enabled, false);
  assert.equal(result.pull.enabled, false);
  assert.deepEqual(result.worktree, { enabled: false, mergeBase: "main" });
  assert.equal(result.highlighted, false);
  // What is pending is unchanged; only starting it waits.
  assert.equal(result.commit.fileCount, 3);
});
