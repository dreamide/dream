import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import type { ApiClient } from "@/lib/api-client";
import type { ProjectConfig } from "@/types/ide";
import { isChatRunning, isChatWaitingOnUser } from "../chat-activity";
import { getBrowserTerminalSessionId } from "../ide-types";
import type { HostCatalog } from "./catalog-actions";
import type { CatalogBaselines } from "./catalog-baselines";
import { updateProjectInList } from "./helpers";
import type { HostReach } from "./host-reach";
import type { IdeStoreGet, IdeStoreSet } from "./ide-store-types";
import { allProjectsOf, directoryOf } from "./workspace-invariants";

export type FolderProblem =
  | "folderTaken"
  | "folderBusy"
  | "folderFailed"
  | "folderDirty";

/** Rebind an existing project on its host. Neither directory is modified. */
export const createProjectFolderChange =
  (
    set: IdeStoreSet,
    get: IdeStoreGet,
    {
      api,
      hosts,
      hasDrafts,
      catalog,
      persist,
      verify,
    }: {
      api: Pick<ApiClient, "hostDirectories">;
      hosts: Pick<HostReach, "reach">;
      hasDrafts: (id: string) => boolean;
      catalog: Pick<CatalogBaselines, "sync">;
      persist: () => void;
      verify: HostCatalog["verifyProjectFolder"];
    },
  ) =>
  async (
    original: ProjectConfig,
    requested: string,
    edit: (project: ProjectConfig) => ProjectConfig,
    signal: AbortSignal,
    onCommit?: () => void,
  ): Promise<FolderProblem | null> => {
    const { id } = original;
    const hostId = getProjectHostId(original);
    if (!requested.trim() || !(await hosts.reach(hostId)) || signal.aborted)
      return "folderFailed";
    const { path } = await api.hostDirectories(
      { path: requested.trim() },
      { hostId, signal },
    );
    if (signal.aborted) return "folderFailed";
    const apply = (current: ProjectConfig): ProjectConfig => {
      const next = edit(current);
      return {
        ...next,
        path,
        icon: next.icon?.source === "custom" ? next.icon : null,
      };
    };
    // This runs at the front of the host queue. The project can close,
    // change or become busy while earlier saves are completing.
    const prepare = (): ProjectConfig | FolderProblem | null => {
      const state = get();
      const project = state.projects.find((item) => item.id === id);
      if (
        signal.aborted ||
        state.persistenceBlocked ||
        !project ||
        project.standalone ||
        project.worktree ||
        directoryOf(project) !== directoryOf(original)
      )
        return "folderFailed";
      const target = directoryOf({ ...project, path });
      if (directoryOf(project) === target) {
        state.updateProject(id, edit);
        return null;
      }
      if (
        allProjectsOf(state).some(
          (item) => item.id !== id && directoryOf(item) === target,
        )
      )
        return "folderTaken";
      if (hasDrafts(id)) return "folderDirty";
      if (
        state.gitWriteByProject[id] ||
        state.projectTerminalSessionIds[id]?.length ||
        state.terminalStatus[getBrowserTerminalSessionId(id)] === "running" ||
        state.chats.some(
          (chat) =>
            chat.projectId === id &&
            (state.sendingChatIds[chat.id] ||
              isChatRunning(state, chat.id) ||
              isChatWaitingOnUser(state, chat.id)),
        )
      )
        return "folderBusy";

      onCommit?.();
      return apply(project);
    };
    return catalog.sync(hostId).saveProjectFolder(id, {
      prepare,
      persist,
      recover: () => verify(hostId, id, path),
      commit: () => {
        // A peer may have closed the tab since dispatch. Keep its position
        // and any unrelated edits, even if the dialog has unmounted.
        set((state) => {
          const current = allProjectsOf(state).find((item) => item.id === id);
          if (!current || getProjectHostId(current) !== hostId) return state;
          return state.projects.includes(current)
            ? { projects: updateProjectInList(state.projects, id, apply) }
            : {
                closedProjects: updateProjectInList(
                  state.closedProjects,
                  id,
                  apply,
                ),
              };
        });
      },
    });
  };
