// The renderer side of the worktree lifecycle. A worktree project is
// created from a parent project, attached when git already lists it,
// completed by merging its branch back into its base, and forgotten in two
// steps: `forgetWorktree` has the main process remove it, and
// `purgeWorktreeProject` drops the app's own record of it. Both dialogs that
// finish a worktree run these through one flow
// (git-actions/worktree-finish.ts), which purges only after a removal went
// through. The worktree's Project and its record are the Host's: it makes
// them when it creates the worktree, or when a worktree git lists is
// opened (packages/host/src/host/hub.js); this window takes the Project it answers.

import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import type { HubProject } from "@dream/protocol/types/hub.js";
import { ApiError, apiClient } from "@/lib/api-client";
import type {
  ProjectConfig,
  ProjectGitWorktreeCleanupResponse,
  ProjectGitWorktreeInfo,
  ProjectGitWorktreeMergeResponse,
  ProjectWorktreeInfo,
} from "@/types/ide";
import { createBranchedChatConfig } from "../chat-branching";
import { normalizeProjectPathKey } from "../ide-state";
import type { HostCatalog } from "./catalog-actions";
import type {
  IdeStoreGet,
  IdeStoreSet,
  StoreActionDependencies,
  WorktreeInitialChatSeed,
  WorktreeProjectCreationResult,
} from "./ide-store-types";
import { commitWorkspaceRemoval } from "./project-runtime-state";
import {
  createTerminalSessionOwner,
  type TerminalSessionOwner,
} from "./terminal-actions";
import * as workspace from "./workspace-document";

const findProjectByPath = (
  projects: ProjectConfig[],
  projectPath: string,
): ProjectConfig | undefined => {
  const pathKey = normalizeProjectPathKey(projectPath);
  return projects.find(
    (project) => normalizeProjectPathKey(project.path) === pathKey,
  );
};

/**
 * The open project a worktree belongs to: the parent it was created from
 * when that is still open, otherwise the open project at its main checkout.
 */
export const resolveWorktreeParentId = (
  projects: ProjectConfig[],
  worktree: Pick<ProjectWorktreeInfo, "mainWorktreePath" | "parentProjectId">,
): string | null =>
  projects.find((project) => project.id === worktree.parentProjectId)?.id ??
  findProjectByPath(
    projects.filter((project) => !project.worktree),
    worktree.mainWorktreePath,
  )?.id ??
  null;

/**
 * The projects on one host: a path names a folder only together with its
 * machine. `hostId` absent is the local host.
 */
const onHost = (projects: ProjectConfig[], hostId: string | undefined) => {
  const host = getProjectHostId({ hostId });
  return projects.filter((project) => getProjectHostId(project) === host);
};

/** The worktree actions in the store (`IdeState`). */
export interface WorktreeActions {
  createWorktreeProject: (
    parentProjectId: string,
    options: {
      activate?: boolean;
      baseRef?: string | null;
      branchName: string;
      initialChatSeed?: WorktreeInitialChatSeed;
    },
  ) => Promise<WorktreeProjectCreationResult | null>;
  /**
   * Opens a worktree git lists as a worktree project of its main checkout
   * (a detached one opens as a plain folder).
   */
  attachWorktreeProject: (
    worktree: ProjectGitWorktreeInfo,
    repo: {
      /** The host of the project it was listed from; local when absent. */
      hostId?: string;
      mainWorktreePath: string;
      repoRoot: string;
    },
  ) => Promise<void>;
  /**
   * Merges the worktree's branch into its base in the main checkout, and
   * refreshes the parent's git status when it moved.
   */
  completeWorktreeProject: (
    projectId: string,
    options?: { acknowledgeUncommitted?: boolean },
  ) => Promise<ProjectGitWorktreeMergeResponse>;
  /**
   * Has the main process remove the worktree (and delete its branch when
   * asked and merged). A worktree git had already forgotten is answered as
   * removed. The app's own record stays until `purgeWorktreeProject`.
   */
  forgetWorktree: (options: {
    /** The branch as listed; resolved from the project record when omitted. */
    branch?: string | null;
    /** The branch head agreed to be lost, for an unmerged branch. */
    confirmedBranchHead?: string | null;
    deleteBranch?: boolean;
    force?: boolean;
    /** The host the worktree is on; the local host when absent. */
    hostId?: string;
    mainWorktreePath: string;
    worktreePath: string;
  }) => Promise<ProjectGitWorktreeCleanupResponse>;
  /**
   * Drops every record of the worktree (open or closed project, chats,
   * per-project state) and activates `activateProjectId`, by default the
   * worktree's parent.
   */
  purgeWorktreeProject: (
    worktreePath: string,
    options?: {
      activateProjectId?: string | null;
      /** The host the worktree is on; the local host when absent. */
      hostId?: string;
    },
  ) => void;
}

export const createWorktreeActions = (
  set: IdeStoreSet,
  get: IdeStoreGet,
  {
    api = apiClient,
    catalog,
    ensureProject = async () => {},
    persistTranscript,
    terminals = createTerminalSessionOwner(set, get),
  }: StoreActionDependencies & {
    /**
     * Applies a Host's catalog changes here (store/catalog-actions.ts): the
     * Project a Host answered, which the Host does not echo back to the
     * window that asked.
     */
    catalog?: Pick<HostCatalog, "applyCatalogChanges">;
    /**
     * Sends a Project its Host does not have yet (store/catalog-baselines.ts):
     * one opened a moment ago may not be saved there.
     */
    ensureProject?: (project: ProjectConfig) => Promise<void>;
    /** Saves a chat's transcript (store/transcript-cache.ts). */
    persistTranscript?: (chatId: string) => Promise<void>;
    /** The Terminal session owner, which stops a removed Project's terminals. */
    terminals?: Pick<TerminalSessionOwner, "dropProject">;
  } = {},
): WorktreeActions => {
  /** Takes a Project its Host made or recorded, as its catalog would. */
  const accept = (hostId: string, project: HubProject) =>
    catalog?.applyCatalogChanges(
      {
        chats: [],
        projects: [project],
        removedChatIds: [],
        removedProjectIds: [],
      },
      hostId,
    );

  return {
    createWorktreeProject: async (parentProjectId, options) => {
      const parentProject = get().projects.find(
        (project) => project.id === parentProjectId,
      );
      if (!parentProject) {
        throw new Error();
      }

      // The Host makes the checkout and its Project, named and configured
      // after the parent and recorded as its worktree.
      const hostId = getProjectHostId(parentProject);
      await ensureProject(parentProject);
      const { project: hostProject } = await api.hubCreateWorktree(
        {
          baseRef: options.baseRef ?? null,
          branchName: options.branchName,
          projectId: parentProjectId,
        },
        { hostId },
      );
      accept(hostId, hostProject);
      const seed = options.initialChatSeed ?? null;
      const created: { value: WorktreeProjectCreationResult | null } = {
        value: null,
      };

      set((state) => {
        const opened = workspace.openProject(
          state,
          state.settings,
          hostProject.path,
          {
            activate: options.activate,
            // On the parent's host: the worktree is a folder there.
            hostId: parentProject.hostId,
            // Already taken from the Host above; should it not have been,
            // it is the Host's Project still.
            create: (project) => ({
              ...project,
              ...(hostProject as Partial<ProjectConfig>),
              lastUsedAt: project.lastUsedAt,
              ui: project.ui,
            }),
            seed: seed
              ? (project) => {
                  const chat = createBranchedChatConfig(
                    seed.sourceChat,
                    project,
                    seed.messageId,
                  );
                  chat.messageCount = seed.messages.length;
                  return { chat, messages: seed.messages };
                }
              : undefined,
          },
        );
        created.value = { chatId: opened.chatId, projectId: opened.projectId };
        // A new worktree opens on its changes (the Git panel's first tab),
        // which are what the worktree is for.
        return {
          ...opened.doc,
          projects: opened.doc.projects.map((project) =>
            project.id === opened.projectId
              ? { ...project, ui: { ...project.ui, rightPanelView: "git" } }
              : project,
          ),
        };
      });

      if (created.value?.chatId && seed) {
        await persistTranscript?.(created.value.chatId);
      }

      return created.value;
    },

    attachWorktreeProject: async (
      listed: ProjectGitWorktreeInfo,
      repo: { hostId?: string; mainWorktreePath: string; repoRoot: string },
    ) => {
      // Its Host records it as a worktree of its main checkout (a detached
      // one is a plain folder), keeping what it recorded at creation.
      const hostId = getProjectHostId({ hostId: repo.hostId });
      const activeBefore = get().activeProjectId;
      try {
        const { project } = await api.hubCreateProject(
          { path: listed.path },
          { hostId },
        );
        accept(hostId, project);
      } catch (error) {
        // An older Host has no Hub API: the folder opens unrecorded.
        console.warn(`Unable to record the worktree ${listed.path}.`, error);
      }
      // Opened in the background when another project was picked meanwhile.
      get().addProject(listed.path, {
        activate: get().activeProjectId === activeBefore,
        hostId: repo.hostId,
      });
    },

    completeWorktreeProject: async (projectId, options = {}) => {
      const project = get().projects.find((item) => item.id === projectId);
      if (!project?.worktree) {
        throw new Error("Project is not a worktree.");
      }
      const result = await api.gitWorktreeMerge(
        {
          acknowledgeUncommitted: options.acknowledgeUncommitted ?? false,
          baseRef: project.worktree.baseRef,
          projectPath: project.path,
        },
        { hostId: getProjectHostId(project) },
      );
      if (result.status === "merged") {
        // The main checkout moved: its status is stale.
        const parentId = resolveWorktreeParentId(
          onHost(get().projects, project.hostId),
          project.worktree,
        );
        if (parentId) {
          get().bumpProjectGitRefreshKey(parentId);
        }
      }
      return result;
    },

    forgetWorktree: async ({
      branch,
      confirmedBranchHead = null,
      deleteBranch = false,
      force = false,
      hostId,
      mainWorktreePath,
      worktreePath,
    }) => {
      const state = get();
      const project = findProjectByPath(
        onHost([...state.projects, ...state.closedProjects], hostId),
        worktreePath,
      );
      if (project && state.projects.includes(project)) {
        void terminals.dropProject(project.id);
      }

      const knownBranch = branch ?? project?.worktree?.branch ?? null;
      // The main checkout's worktrees and branches change however the removal
      // ends, a partial one included: its git state is stale.
      const refreshMainCheckout = () => {
        const mainId = resolveWorktreeParentId(onHost(get().projects, hostId), {
          mainWorktreePath,
          parentProjectId: project?.worktree?.parentProjectId ?? null,
        });
        if (mainId) get().bumpProjectGitRefreshKey(mainId);
      };
      try {
        return await api.gitWorktreeCleanup(
          {
            branch: knownBranch,
            confirmedBranchHead,
            deleteBranch,
            force,
            projectPath: mainWorktreePath,
            worktreePath,
          },
          { hostId: getProjectHostId({ hostId }) },
        );
      } catch (error) {
        // Git had already forgotten it: as gone as a removal would leave it.
        if (error instanceof ApiError && error.status === 404) {
          return {
            branch: knownBranch,
            branchDeleted: false,
            branchDeleteError: null,
            path: worktreePath,
            pruned: true,
            removed: true,
          } satisfies ProjectGitWorktreeCleanupResponse;
        }
        throw error;
      } finally {
        refreshMainCheckout();
      }
    },

    purgeWorktreeProject: (worktreePath, options = {}) => {
      const worktreePathKey = normalizeProjectPathKey(worktreePath);
      const hostProjects = onHost(get().projects, options.hostId);
      const openProject = findProjectByPath(hostProjects, worktreePath);
      const activateProjectId =
        options.activateProjectId ??
        (openProject?.worktree
          ? resolveWorktreeParentId(hostProjects, openProject.worktree)
          : null);
      const host = getProjectHostId({ hostId: options.hostId });
      if (openProject) {
        get().closeProject(openProject.id);
      }

      // The worktree's chats go with it.
      const current = get();
      void commitWorkspaceRemoval(
        set,
        terminals,
        workspace.removeProjects(
          current,
          current.settings,
          [...current.projects, ...current.closedProjects]
            .filter(
              (item) =>
                normalizeProjectPathKey(item.path) === worktreePathKey &&
                getProjectHostId(item) === host,
            )
            .map((item) => item.id),
        ),
      );

      if (
        activateProjectId &&
        get().projects.some((project) => project.id === activateProjectId)
      ) {
        get().setActiveProjectId(activateProjectId);
        get().bumpProjectGitRefreshKey(activateProjectId);
      }
    },
  };
};
