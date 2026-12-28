// Link a Git checkout to its catalog Project. Recognition, creation,
// stale-record recovery and removal share the same ownership rules.
import { randomUUID } from "node:crypto";
import { normalizeProjectPathKey } from "@dream/protocol/catalog-entries.js";
import { canonicalProjectRoot } from "../api/project-git/files.js";
import {
  createProjectGitWorktree,
  forgetProjectGitWorktree,
  listProjectGitWorktrees,
  mergeProjectGitWorktree,
  WorktreeNotFoundError,
} from "../api/project-git/worktree-lifecycle.js";
import { RouteError } from "../api/shared/json-route.js";
import { reachesAll } from "./auth/grants.js";

export function createHubWorktrees({
  catalog,
  projectOrThrow,
  removeProject,
  busyChatIds,
  reaches,
  assertMayCreate,
  git = {
    create: createProjectGitWorktree,
    forget: forgetProjectGitWorktree,
    list: listProjectGitWorktrees,
    merge: mergeProjectGitWorktree,
  },
}) {
  /**
   * The worktree record of `folder` when it is a linked worktree of a
   * repository (on a branch): its main checkout, and the Project there as
   * its parent when there is one. Null for any other folder.
   * @param {string} folder
   * @param {any[]} projects
   */
  const worktreeRecordAt = async (folder, projects) => {
    const listing = await git.list(folder).catch(() => null);
    if (!listing?.isRepo || !listing.mainWorktreePath) return null;
    const key = normalizeProjectPathKey(canonicalProjectRoot(folder));
    const mainKey = normalizeProjectPathKey(
      canonicalProjectRoot(listing.mainWorktreePath),
    );
    const entry = listing.worktrees.find(
      (worktree) =>
        normalizeProjectPathKey(canonicalProjectRoot(worktree.path)) === key,
    );
    if (!entry?.branch || mainKey === key) return null;
    const parent = projects.find(
      (project) =>
        !project.worktree &&
        normalizeProjectPathKey(canonicalProjectRoot(project.path)) === mainKey,
    );
    return {
      baseRef: null,
      branch: entry.branch,
      createdAt: new Date().toISOString(),
      kind: "worktree",
      mainWorktreePath: listing.mainWorktreePath,
      managed: entry.appManaged === true,
      parentProjectId: parent?.id ?? null,
      repoRoot: listing.repoRoot,
    };
  };

  return {
    worktreeRecordAt,
    operations: {
      /**
       * A git worktree of a Project's repository on a new branch, and its
       * Project: named and configured after its parent, recorded as its
       * worktree.
       */
      async createWorktree(
        { projectId, branchName, baseRef },
        { grant, origin = null } = {},
      ) {
        // A worktree is a new Project: only for a Grant that may make one.
        // A worktree of a token's own Project is that token's too.
        assertMayCreate(grant, {});
        const ownerTokenId = grant?.tokenId ?? null;
        const parent = await projectOrThrow(projectId);
        const created = await git.create(parent.path, {
          baseRef: baseRef ?? "",
          branchName,
        });
        const project = {
          browserUrl: parent.browserUrl ?? "",
          icon: null,
          id: randomUUID(),
          model: parent.model,
          modelSpeed: parent.modelSpeed,
          name: `${parent.name} / ${created.branch}`,
          path: created.path,
          provider: parent.provider,
          reasoningEffort: parent.reasoningEffort ?? null,
          runCommand: parent.runCommand ?? "pnpm dev",
          standalone: null,
          worktree: {
            baseRef: created.baseRef,
            branch: created.branch,
            createdAt: new Date().toISOString(),
            kind: "worktree",
            mainWorktreePath: created.mainWorktreePath,
            managed: true,
            parentProjectId: parent.id,
            repoRoot: created.repoRoot,
          },
        };
        let result = await catalog.applyChanges(
          { projects: [project] },
          { origin, ownerTokenId },
        );
        // A Project left at that folder by a worktree removed outside Dream
        // becomes this one; not for a Grant that reaches only some Projects,
        // which that one may not be among.
        const stale = result.conflicts?.[0]?.existingId;
        if (stale && grant && !reachesAll(grant)) {
          await git
            .forget(created.mainWorktreePath, {
              branch: created.branch,
              deleteBranch: false,
              force: true,
              worktreePath: created.path,
            })
            .catch(() => undefined);
          throw new RouteError(
            `Another project already uses ${created.path}.`,
            409,
          );
        }
        if (stale) {
          project.id = stale;
          result = await catalog.applyChanges(
            { projects: [project] },
            { origin },
          );
        }
        if (!result.projectIds.includes(project.id)) {
          throw new RouteError("Unable to record the worktree's project.", 500);
        }
        return { project: await projectOrThrow(project.id), worktree: created };
      },

      /**
       * Finishes a worktree Project: merges its branch into its base, removes
       * the worktree and its Project, or both (a removal only after a merge
       * that went through).
       */
      async finishWorktree(
        {
          projectId,
          merge = true,
          remove = true,
          deleteBranch = false,
          acknowledgeUncommitted = false,
          force = false,
          confirmedBranchHead = null,
        },
        { grant, origin = null } = {},
      ) {
        const project = await projectOrThrow(projectId);
        if (!project.worktree) {
          throw new RouteError("That project is not a worktree.", 400);
        }
        // Merging and removing change its main checkout too: that is its
        // parent Project's, which must be in reach.
        if (!reaches(grant, project.worktree.parentProjectId ?? undefined)) {
          throw new RouteError(
            "This token does not reach the worktree's parent Project.",
            403,
          );
        }
        let merged = null;
        if (merge) {
          merged = await git.merge(project.path, {
            acknowledgeUncommitted,
            baseRef: project.worktree.baseRef ?? null,
          });
          if (merged.status !== "merged") {
            return { merge: merged, removal: null, removed: false };
          }
        }
        if (!remove) return { merge: merged, removal: null, removed: false };
        const busy = await busyChatIds();
        const { chats } = await catalog.list();
        if (
          chats.some(
            (chat) => chat.projectId === projectId && busy.has(chat.id),
          )
        ) {
          throw new RouteError(
            "A chat in that worktree is still working. Stop it first.",
            409,
          );
        }
        let removal;
        try {
          removal = await git.forget(project.worktree.mainWorktreePath, {
            branch: project.worktree.branch,
            confirmedBranchHead,
            deleteBranch,
            force,
            worktreePath: project.path,
          });
        } catch (error) {
          // Git had already forgotten it: as gone as a removal leaves it.
          if (!(error instanceof WorktreeNotFoundError)) throw error;
          removal = null;
        }
        return {
          merge: merged,
          removal,
          removed: await removeProject(project, origin),
        };
      },
    },
  };
}
