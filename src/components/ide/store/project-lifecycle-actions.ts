import type { ProjectConfig, ProjectWorktreeInfo } from "@/types/ide";
import { chatTurnOutcomes } from "../chat-turn-outcome";
import type { TabView } from "../project-kind";
import { createHostReach, type HostReach } from "./host-reach";
import type { IdeStoreGet, IdeStoreSet } from "./ide-store-types";
import { commitWorkspaceRemoval } from "./project-runtime-state";
import {
  createTerminalSessionOwner,
  type TerminalSessionOwner,
} from "./terminal-actions";
import * as workspace from "./workspace-document";

/** The project actions in the store (`IdeState`). */
export interface ProjectLifecycleActions {
  reorderProjects: (fromIndex: number, toIndex: number, view?: TabView) => void;
  cycleProject: (step: 1 | -1, view?: TabView) => void;
  /** Shows the active Host's last-used ordinary Project (or empty Code view). */
  showCodeView: () => void;
  setActiveProjectId: (id: string | null) => void;
  addProject: (
    path: string,
    options?: {
      activate?: boolean;

      /**
       * Marks the project as a Git worktree. Only fills in projects that do
       * not already carry worktree info, so details recorded at creation
       * (base branch, creation time) are kept.
       */
      worktree?: ProjectWorktreeInfo;
    },
  ) => void;
  /**
   */
  openProject: (
    path: string,
    options?: { activate?: boolean; signal?: AbortSignal },
  ) => Promise<boolean>;
  closeProject: (projectId: string) => void;
  /**
   * Removes a closed project for good, with its chats: from this window and
   * from its host's catalog. Its folder is not touched.
   */
  forgetClosedProject: (projectId: string) => void;
  updateProject: (
    projectId: string,
    updater: (project: ProjectConfig) => ProjectConfig,
  ) => void;
}

export const createProjectLifecycleActions = (
  set: IdeStoreSet,
  get: IdeStoreGet,
  {
    terminals = createTerminalSessionOwner(set, get),
    hosts = createHostReach(get),
    persist,
    confirmClose,
  }: {
    confirmClose?: (projectId: string) => boolean | Promise<boolean>;
    /** The Terminal session owner, which stops a Project's terminals. */
    terminals?: Pick<TerminalSessionOwner, "dropProject">;
    /** The Host reach owner, which reaches a Host before opening on it. */
    hosts?: Pick<HostReach, "reach">;
    /** Saves every slice now (the save scheduler in ide-store.ts). */
    persist: () => void;
  },
): ProjectLifecycleActions => ({
  reorderProjects: (fromIndex, toIndex, view) => {
    set((state) =>
      workspace.reorderProjectTabs(
        state,
        state.settings,
        fromIndex,
        toIndex,
        view,
      ),
    );
  },

  cycleProject: (step, view) => {
    const before = get().activeProjectId;
    set((state) => workspace.cycleProjectTab(state, step, view));
    const { activeProjectId, chats } = get();
    if (activeProjectId && activeProjectId !== before) {
      chatTurnOutcomes.seen(
        chats
          .filter((chat) => chat.projectId === activeProjectId)
          .map((chat) => chat.id),
      );
    }
  },

  showCodeView: () => {
    get().cancelChatVisit?.();
    const before = get().activeProjectId;
    set((state) => workspace.showCodeView(state));
    const { activeProjectId, chats } = get();
    if (activeProjectId && activeProjectId !== before) {
      chatTurnOutcomes.seen(
        chats
          .filter((chat) => chat.projectId === activeProjectId)
          .map((chat) => chat.id),
      );
    }
  },

  setActiveProjectId: (id: string | null) => {
    get().cancelChatVisit?.();
    set((state) => workspace.activateProject(state, id));
    // Chats that finished while the user was elsewhere lose their mark
    // once their project is in front.
    const { activeProjectId, chats } = get();
    if (activeProjectId)
      chatTurnOutcomes.seen(
        chats
          .filter((chat) => chat.projectId === activeProjectId)
          .map((chat) => chat.id),
      );
  },

  addProject: (
    path: string,
    options?: {
      activate?: boolean;

      worktree?: ProjectWorktreeInfo;
    },
  ) => {
    const state = get();
    void commitWorkspaceRemoval(
      set,
      terminals,
      workspace.showProject(state, state.settings, path, {
        activate: options?.activate,

        worktree: options?.worktree,
      }),
    );
  },

  openProject: async (path, options) => {
    const trimmed = path.trim();
    if (!trimmed || options?.signal?.aborted) return false;
    // The catalog may already contain this folder under a different id.
    if (!(await hosts.reach())) return false;
    if (options?.signal?.aborted) return false;
    get().addProject(trimmed, { activate: options?.activate });
    return true;
  },

  closeProject: (projectId: string) => {
    const close = () => {
      const state = get();
      void commitWorkspaceRemoval(
        set,
        terminals,
        workspace.closeProject(state, state.settings, projectId),
      );
    };
    const approved = confirmClose?.(projectId) ?? true;
    if (approved === true) close();
    else if (approved)
      void approved.then((ok) => {
        if (ok) close();
      });
  },

  forgetClosedProject: (projectId: string) => {
    if (!get().closedProjects.some((project) => project.id === projectId)) {
      return;
    }
    const state = get();
    void commitWorkspaceRemoval(
      set,
      terminals,
      workspace.removeProjects(state, state.settings, [projectId]),
    );
    // Its host's catalog hears of the removal with the next save.
    persist();
  },

  updateProject: (
    projectId: string,
    updater: (project: ProjectConfig) => ProjectConfig,
  ) => {
    set((state) => ({
      projects: state.projects.map((project) =>
        project.id === projectId ? updater(project) : project,
      ),
    }));
  },
});
