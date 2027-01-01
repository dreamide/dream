import {
  createEmptyPersistedState,
  decodePersistedState,
  encodePersistedState,
  mergeWorkspaceAndCatalog,
  plainPersistedFieldsOf,
} from "@dream/desktop-shared/persisted-state-codec.js";
import { hostProtocolProblem } from "@dream/protocol/host-verification.js";
import type { CatalogResponse } from "@dream/protocol/types/catalog.js";
import type { UIMessage } from "ai";
import { ApiError, apiClient } from "@/lib/api-client";
import {
  type ClientPlatform,
  getClientPlatform,
} from "@/lib/connections/platform";
import { connectionSupervisor } from "@/lib/connections/runtime";
import type { WorkspaceStorage } from "@/lib/connections/workspace-storage";
import { SHOWN_PROJECT_KINDS } from "@/lib/host-socket";
import type {
  ApplicationPreferences,
  PersistedIdeState,
  PersistedWorkspace,
} from "@/types/ide";
import type { IdeState } from "./ide-store-types";
import {
  copyWorkspaceRecord,
  recordLoadedWorkspace,
  recordWorkspace,
  takeWorkspaceChanges,
  type WorkspaceRecord,
} from "./workspace-save";

// Workspace rows describe this desktop. Only a verified catalog establishes a save baseline.
const STATE_LOAD_TIMEOUT_MS = 8000;
/**
 * Loading at startup: the local API can be slow while the app starts, so
 * each part gets longer, and the whole load a few tries.
 */
const STARTUP_LOAD_TIMEOUT_MS = 30_000;
const STARTUP_LOAD_ATTEMPTS = 3;
const MAX_SAVE_RETRIES = 5;
const RETRY_BASE_MS = 500;

export interface PersistenceTimers {
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(id: ReturnType<typeof setTimeout>): void;
}

export interface WorkspacePersistenceDeps {
  getPlatform?: () => Pick<ClientPlatform, "desktop" | "kind" | "workspace">;
  loadCatalog?: (
    timeoutMs: number,
    signal?: AbortSignal,
  ) => Promise<CatalogResponse>;
  supervisor?: Pick<typeof connectionSupervisor, "get" | "set">;
  timers?: PersistenceTimers;
  startupAttempts?: number;
  startupTimeoutMs?: number;
  stateLoadTimeoutMs?: number;
  retryBaseMs?: number;
  maxRetries?: number;
}

/** What a window starts from. */
export interface StartupState {
  /** The workspace merged with the selected Host's catalog, decoded. */
  state: PersistedIdeState;
  /**
   * Whether the workspace was read. A window that could not read it holds
   * defaults and saves nothing, which would overwrite the user's settings
   * and projects with them.
   */
  workspaceLoaded: boolean;
  /**
   * The selected Host's catalog, when it loaded: `state` holds it, so it is the
   * selected Host's baseline (catalog-baselines.ts), and it says which chats
   * run or wait now. Null while only its snapshot shows.
   */
  homeCatalog: CatalogResponse | null;
}

/**
 * Encodes the workspace slice of live IDE state for persistence. Only a
 * project or chat change needs the chats encoded (a project's UI is checked
 * against them).
 */
export const encodeIdeWorkspace = (
  state: IdeState,
  catalogChanged: boolean,
): PersistedIdeState => {
  const {
    activeProjectId,
    activeBrowserTabIdByProject,
    browserTabsByProject,
    chats,
    closedProjects,
    savedPrompts,
    projects,
    settings,
  } = state;
  return encodePersistedState({
    ...plainPersistedFieldsOf(state),
    activeBrowserTabIdByProject,
    activeProjectId,
    savedPrompts,
    browserTabsByProject,
    // Config and saved prompts do not depend on chats.
    chats: catalogChanged ? chats : [],
    closedProjects,
    // Message bodies have their own per-chat persistence path.
    messagesByChatId: {},
    projects,
    settings,
  }) as PersistedIdeState;
};

const defaultTimers: PersistenceTimers = {
  clearTimeout: (id) => clearTimeout(id),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
};

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  timers: PersistenceTimers = defaultTimers,
): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timeoutId = timers.setTimeout(
          () => reject(new Error(message)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      timers.clearTimeout(timeoutId);
    }
  }
};

/** the Host's catalog, raw. */
export const loadCatalog = (
  timeoutMs: number = STATE_LOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<CatalogResponse> =>
  withTimeout(
    apiClient.catalog({ kinds: SHOWN_PROJECT_KINDS }, { signal }),
    timeoutMs,
    "Timed out loading the catalog.",
  );

export const loadPersistedChatMessages = async (
  chatId: string,
): Promise<UIMessage[]> => {
  try {
    return await withTimeout(
      apiClient.catalogTranscript({ chatId }),
      STATE_LOAD_TIMEOUT_MS,
      `Timed out loading messages for chat ${chatId}.`,
    );
  } catch (error) {
    console.warn(`Unable to load messages for chat ${chatId}.`, error);
    throw error;
  }
};

/**
 * Cached project names and paths while waiting for the selected Host.
 */
const snapshotCatalog = (workspace: PersistedWorkspace): CatalogResponse => ({
  chats: [],
  projects: workspace.workspaceProjects
    .filter(
      (entry) =>
        entry.hostId === "local" &&
        typeof entry.snapshot?.path === "string" &&
        entry.snapshot.path.trim() !== "",
    )
    .map((entry) => ({ ...entry.snapshot, id: entry.projectId })),
});

type DesiredWorkspace = {
  record: ReturnType<typeof recordWorkspace>;
  hasBaseline: boolean;
};

function combineDesired(
  earlier: DesiredWorkspace | undefined,
  later: DesiredWorkspace,
): DesiredWorkspace {
  if (!earlier || later.record.rows) return later;
  return {
    record: { ...later.record, rows: earlier.record.rows },
    hasBaseline: earlier.hasBaseline,
  };
}

export interface WorkspacePersistence {
  load(signal?: AbortSignal): Promise<StartupState>;
  save(
    encoded: PersistedIdeState,
    options: { hasBaseline: boolean; rows: boolean },
  ): void;
  flushPending(): Promise<void>;
  flushForClose(): Promise<boolean>;
  getLoadedWorkspace(): PersistedWorkspace;
  resumeApplication(preferences: ApplicationPreferences): void;
  dispose(): void;
}

export function createWorkspacePersistence(
  deps: WorkspacePersistenceDeps = {},
): WorkspacePersistence {
  const getPlatform = deps.getPlatform ?? getClientPlatform;
  const fetchCatalog = deps.loadCatalog ?? loadCatalog;
  const supervisor = deps.supervisor ?? connectionSupervisor;
  const timers = deps.timers ?? defaultTimers;
  const startupAttempts = deps.startupAttempts ?? STARTUP_LOAD_ATTEMPTS;
  const startupTimeoutMs = deps.startupTimeoutMs ?? STARTUP_LOAD_TIMEOUT_MS;
  const stateLoadTimeoutMs = deps.stateLoadTimeoutMs ?? STATE_LOAD_TIMEOUT_MS;
  const retryBaseMs = deps.retryBaseMs ?? RETRY_BASE_MS;
  const maxRetries = deps.maxRetries ?? MAX_SAVE_RETRIES;

  let workspaceLoaded = false;
  let loadedWorkspace: PersistedWorkspace = { workspaceProjects: [] };
  let savedWorkspace: WorkspaceRecord | null = null;
  let activeWorkspaceStorage: WorkspaceStorage | null = null;
  let loadGeneration = 0;

  let desired: DesiredWorkspace | undefined;
  let writing: Promise<void> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  const loadHomeCatalog = async (
    _workspace: PersistedWorkspace,
    signal?: AbortSignal,
  ): Promise<CatalogResponse | null> => {
    if (signal?.aborted) return null;
    const platform = getPlatform();
    let catalog: CatalogResponse;
    try {
      catalog = await fetchCatalog(
        platform.kind === "desktop" ? startupTimeoutMs : stateLoadTimeoutMs,
        signal,
      );
    } catch (error) {
      if (signal?.aborted) return null;
      const status = supervisor.get().status;
      if (
        platform.desktop?.hostMode === "detached" &&
        error instanceof ApiError &&
        error.status === 503 &&
        (status === "offline" || status === "reconnecting")
      )
        return null;
      throw error;
    }
    if (signal?.aborted) return null;
    const error = hostProtocolProblem(catalog.host?.hostProtocolVersion);
    if (error) {
      supervisor.set("incompatible", error);
      return null;
    }
    return catalog;
  };

  const loadOnce = async (
    signal?: AbortSignal,
  ): Promise<{
    homeCatalog: CatalogResponse | null;
    state: PersistedIdeState;
  }> => {
    const storage = getPlatform().workspace;
    activeWorkspaceStorage = storage;
    const workspace = await withTimeout(
      storage.load(),
      startupTimeoutMs,
      "Timed out loading persisted Dream state.",
      timers,
    );
    loadGeneration += 1;
    loadedWorkspace = workspace;
    savedWorkspace = recordLoadedWorkspace(workspace);
    const loadedCatalog = await loadHomeCatalog(workspace, signal);
    const catalog = loadedCatalog ?? snapshotCatalog(workspace);
    const state = decodePersistedState(
      mergeWorkspaceAndCatalog({
        catalog,

        workspace,
      }),
    );
    return { homeCatalog: loadedCatalog, state };
  };

  // Keep a single latest snapshot while a write is in flight. Only a
  // successful commit advances the baseline, including when IPC returns false.
  async function drainWorkspace() {
    while (desired && savedWorkspace) {
      const sending: DesiredWorkspace = desired;
      desired = undefined;
      const generation = loadGeneration;
      const before = savedWorkspace;
      const next = copyWorkspaceRecord(before);
      const changes = takeWorkspaceChanges(
        next,
        sending.record,
        sending.hasBaseline,
      );
      if (!changes) continue;
      try {
        const storage = activeWorkspaceStorage ?? getPlatform().workspace;
        if (!(await storage.saveChanges(changes)))
          throw new Error("Workspace write was refused.");
        if (generation !== loadGeneration || !savedWorkspace) return;
        savedWorkspace = next;
        failures = 0;
      } catch (error) {
        if (generation !== loadGeneration) return;
        desired = desired ? combineDesired(sending, desired) : sending;
        console.warn("Unable to save the Dream workspace.", error);
        if (++failures <= maxRetries)
          retry = timers.setTimeout(
            startWrite,
            retryBaseMs * 2 ** (failures - 1),
          );
        return;
      }
    }
  }

  function startWrite() {
    if (retry) timers.clearTimeout(retry);
    retry = undefined;
    if (writing) return;
    writing = drainWorkspace().finally(() => {
      writing = undefined;
      if (desired && !retry && failures <= maxRetries) startWrite();
    });
  }

  return {
    async load(signal?: AbortSignal) {
      for (let attempt = 1; attempt <= startupAttempts; attempt += 1) {
        try {
          const loaded = await loadOnce(signal);
          workspaceLoaded = true;
          return { ...loaded, workspaceLoaded };
        } catch (error) {
          console.warn(
            `Unable to load persisted Dream state (attempt ${attempt} of ${startupAttempts}).`,
            error,
          );
        }
      }
      return {
        homeCatalog: null,
        state: createEmptyPersistedState(),
        workspaceLoaded: false,
      };
    },

    save(encoded, { hasBaseline, rows }) {
      if (!workspaceLoaded || !savedWorkspace) return;
      const record = recordWorkspace(encoded, { rows });
      // The raw workspace codec must still round-trip legacy records. Never
      // copy host credentials into a live save or erase an unimported record.
      record.config.delete("settings.mcpServers");
      desired = combineDesired(desired, {
        record,
        hasBaseline,
      });
      if (failures > maxRetries) failures = 0;
      startWrite();
    },

    async flushPending() {
      while (writing) await writing;
    },

    // A retry may be sleeping or exhausted even when no write is active.
    // Give the latest snapshot one immediate retry before asking the user.
    async flushForClose() {
      while (writing) await writing;
      if (desired) {
        startWrite();
        while (writing) await writing;
      }
      return !desired;
    },

    getLoadedWorkspace: () => loadedWorkspace,

    // A resumed view may have missed edits in another workspace. Adopt
    // the profile's baseline too, so an immediate undo still gets saved.
    resumeApplication({ settings, chatSort, savedPrompts }) {
      if (!savedWorkspace) return;
      for (const [key, value] of Object.entries(settings)) {
        savedWorkspace.config.set(`settings.${key}`, JSON.stringify(value));
      }
      savedWorkspace.config.set("chatSort", JSON.stringify(chatSort));
      savedWorkspace.savedPrompts = JSON.stringify(savedPrompts);
    },

    dispose() {
      if (retry) timers.clearTimeout(retry);
      retry = undefined;
    },
  };
}

/** Default renderer persistence instance. */
export const workspacePersistence = createWorkspacePersistence();

export const getLoadedWorkspace = () =>
  workspacePersistence.getLoadedWorkspace();
export const loadPersistedIdeState = (signal?: AbortSignal) =>
  workspacePersistence.load(signal);
export const savePersistedWorkspace = (
  encoded: PersistedIdeState,
  options: { hasBaseline: boolean; rows: boolean },
) => workspacePersistence.save(encoded, options);
