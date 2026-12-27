import type {
  DesktopApi,
  PersistedWorkspace,
  WorkspaceChanges,
} from "@/types/ide";

export interface WorkspaceStorage {
  /** The workspace as stored, after every save that resolved before it. */
  load(): Promise<PersistedWorkspace>;
  /** Writes one change set; resolves once it is stored. */
  saveChanges(changes: WorkspaceChanges): Promise<boolean>;
}

/** The desktop's workspace: the main process's database, over IPC. */
export const createDesktopWorkspaceStorage = (
  desktopApi: DesktopApi,
): WorkspaceStorage => ({
  load: () => desktopApi.loadState(),
  saveChanges: (changes) => desktopApi.saveWorkspaceChanges(changes),
});
