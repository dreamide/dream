import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import type { ApiClient } from "@/lib/api-client";
import type { ProjectConfig } from "@/types/ide";
import { isChatRunning, isChatWaitingOnUser } from "../chat-activity";
import { getBrowserTerminalSessionId } from "../ide-types";
import type { CatalogBaselines } from "./catalog-baselines";
import type { HostReach } from "./host-reach";
import type { IdeStoreGet } from "./ide-store-types";
import { allProjectsOf, directoryOf } from "./workspace-invariants";

export type FolderProblem =
  | "folderTaken"
  | "folderBusy"
  | "folderFailed"
  | "folderDirty";

/** Rebind an existing project on its host. Neither directory is modified. */
export const createProjectFolderChange =
  (
    get: IdeStoreGet,
    {
      api,
      hosts,
      hasDrafts,
      catalog,
    }: {
      api: Pick<ApiClient, "hostDirectories">;
      hosts: Pick<HostReach, "reach">;
      hasDrafts: (id: string) => boolean;
      catalog: Pick<CatalogBaselines, "sync">;
    },
  ) =>
  async (
    original: ProjectConfig,
    requested: string,
    edit: (project: ProjectConfig) => ProjectConfig,
    signal: AbortSignal,
  ): Promise<FolderProblem | null> => {
    const { id } = original;
    const hostId = getProjectHostId(original);
    if (!requested.trim() || !(await hosts.reach(hostId)) || signal.aborted)
      return "folderFailed";
    const { path } = await api.hostDirectories(
      { path: requested.trim() },
      { hostId, signal },
    );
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

    const apply = (current: ProjectConfig): ProjectConfig => {
      const next = edit(current);
      return {
        ...next,
        path,
        icon: next.icon?.source === "custom" ? next.icon : null,
      };
    };
    const problem = await catalog
      .sync(hostId)
      .saveProjectFolder(apply(project));
    if (!problem) get().updateProject(id, apply);
    return problem;
  };
