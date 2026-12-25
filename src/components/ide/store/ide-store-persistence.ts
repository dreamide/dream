import {
  acceptHostDescriptor,
  normalizeHostConnections,
} from "@dream/desktop-shared/host-connections.js";
import {
  createEmptyPersistedState,
  decodePersistedState,
  encodePersistedState,
  mergeWorkspaceAndCatalog,
  normalizeSshHosts,
  plainPersistedFieldsOf,
} from "@dream/desktop-shared/persisted-state-codec.js";
import type { CatalogResponse } from "@dream/protocol/types/catalog.js";
import type { UIMessage } from "ai";
import { ApiError, apiClient } from "@/lib/api-client";
import {
  type ClientPlatform,
  getClientPlatform,
} from "@/lib/connections/platform";
import { connectionSupervisor } from "@/lib/connections/runtime";
import type { WorkspaceStorage } from "@/lib/connections/workspace-storage";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { SHOWN_PROJECT_KINDS } from "@/lib/host-socket";
import type {
  PersistedIdeState,
  PersistedWorkspace,
  PersistedWorkspaceProject,
  WorkspaceChanges,
} from "@/types/ide";
import type { IdeState } from "./ide-store-types";
import { isPeerSharedConfigKey, mergePeerWorkspace } from "./workspace-peers";
import {
  copyWorkspaceRecord,
  recordLoadedWorkspace,
  recordWorkspace,
  takeWorkspaceChanges,
  type WorkspaceRecord,
  workspaceBaselineOf,
} from "./workspace-save";

// Where persisted state lives. The client's workspace (config, saved
// prompts, which projects are open on which host, their UI) is the
// client's own: the main process's database on the desktop, IndexedDB in
// a browser (connections/workspace-storage.ts). Projects, chats and
// transcripts are each host's catalog, over that host's API
// (catalog-baselines.ts keeps them in step). The home host's catalog loads with
// the workspace; an SSH host's when it connects. Until then its projects
// show as their workspace rows cached them (codec mergeWorkspaceAndCatalog,
// snapshotHostIds). A browser client whose home host cannot be reached at
// startup shows the home host's projects that way too, until it can.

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
  getPlatform?: () => Pick<
    ClientPlatform,
    "desktop" | "homeLabel" | "homeRoute" | "kind" | "workspace"
  >;
  loadCatalog?: (
    hostId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ) => Promise<CatalogResponse>;
  supervisor?: Pick<typeof connectionSupervisor, "get" | "set">;
  timers?: PersistenceTimers;
  onPageShow?: (listener: () => void) => () => void;
  startupAttempts?: number;
  startupTimeoutMs?: number;
  stateLoadTimeoutMs?: number;
  retryBaseMs?: number;
  maxRetries?: number;
}

/** What a window starts from. */
export interface StartupState {
  /** The workspace merged with the home host's catalog, decoded. */
  state: PersistedIdeState;
  /**
   * Whether the workspace was read. A window that could not read it holds
   * defaults and saves nothing, which would overwrite the user's settings
   * and projects with them.
   */
  workspaceLoaded: boolean;
  /**
   * The home host's catalog, when it loaded: `state` holds it, so it is the
   * home host's baseline (catalog-baselines.ts), and it says which chats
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

const defaultOnPageShow = (listener: () => void) => {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("pageshow", listener);
  return () => window.removeEventListener("pageshow", listener);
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

/** `hostId`'s catalog, raw. */
export const loadCatalog = (
  hostId: string = LOCAL_HOST_ID,
  timeoutMs: number = STATE_LOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<CatalogResponse> =>
  withTimeout(
    apiClient.catalog({ kinds: SHOWN_PROJECT_KINDS }, { hostId, signal }),
    timeoutMs,
    `Timed out loading the catalog of host ${hostId}.`,
  );

export const loadPersistedChatMessages = async (
  chatId: string,
): Promise<UIMessage[]> => {
  try {
    // The route client sends it to the host of the chat's project.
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
 * The home host's projects as its workspace rows cached them, as a catalog
 * with no chats: what a browser client shows while its home host is away.
 */
const snapshotCatalog = (workspace: PersistedWorkspace): CatalogResponse => ({
  chats: [],
  projects: workspace.workspaceProjects
    .filter(
      (entry) =>
        entry.hostId === LOCAL_HOST_ID &&
        typeof entry.snapshot?.path === "string" &&
        entry.snapshot.path.trim() !== "",
    )
    .map((entry) => ({ ...entry.snapshot, id: entry.projectId })),
});

type DesiredWorkspace = {
  record: ReturnType<typeof recordWorkspace>;
  hosts: ReadonlySet<string>;
};

function combineDesired(
  earlier: DesiredWorkspace | undefined,
  later: DesiredWorkspace,
): DesiredWorkspace {
  if (!earlier || later.record.rows) return later;
  return {
    record: { ...later.record, rows: earlier.record.rows },
    hosts: earlier.hosts,
  };
}

/**
 * Applies only the fields `changes` actually committed from `committed` onto
 * `current`, preserving any concurrent peer-row rebases on unrelated keys.
 */
function mergeCommittedChanges(
  current: WorkspaceRecord,
  committed: WorkspaceRecord,
  changes: WorkspaceChanges,
): WorkspaceRecord {
  const merged = copyWorkspaceRecord(current);
  for (const key of Object.keys(changes.config ?? {})) {
    const json = committed.config.get(key);
    if (json !== undefined) merged.config.set(key, json);
  }
  if (changes.savedPrompts !== undefined) {
    merged.savedPrompts = committed.savedPrompts;
    merged.savedPromptItems = committed.savedPromptItems;
  }
  for (const row of [
    ...(changes.upsertRows ?? []),
    ...(changes.moveRows ?? []),
  ]) {
    const key = `${row.hostId}\0${row.projectId}`;
    const entry = committed.rows.get(key);
    if (entry) merged.rows.set(key, entry);
  }
  for (const row of changes.removeRows ?? []) {
    merged.rows.delete(`${row.hostId}\0${row.projectId}`);
  }
  return merged;
}

export interface WorkspacePersistence {
  load(signal?: AbortSignal): Promise<StartupState>;
  save(
    encoded: PersistedIdeState,
    options: { hostIds: ReadonlySet<string>; rows: boolean },
  ): void;
  flushPending(): Promise<void>;
  flushForClose(): Promise<boolean>;
  getLoadedWorkspace(): PersistedWorkspace;
  peerProjectRows(): PersistedWorkspaceProject[];
  followPeers(
    flush: () => void,
    hasEdits: () => boolean,
    apply: (peer: PersistedWorkspace) => PersistedIdeState | undefined,
  ): (() => void) | undefined;
  applyPeerRowsForNewProjects(options: {
    hostId: string;
    priorProjectIds: ReadonlySet<string>;
    getState: () => IdeState;
    applyPatch: (patch: Partial<IdeState>) => void;
  }): boolean;
  dispose(): void;
}

export function createWorkspacePersistence(
  deps: WorkspacePersistenceDeps = {},
): WorkspacePersistence {
  const getPlatform = deps.getPlatform ?? getClientPlatform;
  const fetchCatalog = deps.loadCatalog ?? loadCatalog;
  const supervisor = deps.supervisor ?? connectionSupervisor;
  const timers = deps.timers ?? defaultTimers;
  const onPageShow = deps.onPageShow ?? defaultOnPageShow;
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
  let stopPeers: (() => void) | undefined;

  const loadHomeCatalog = async (
    workspace: PersistedWorkspace,
    signal?: AbortSignal,
  ): Promise<CatalogResponse | null> => {
    if (signal?.aborted) return null;
    const platform = getPlatform();
    let catalog: CatalogResponse;
    try {
      catalog = await fetchCatalog(
        LOCAL_HOST_ID,
        platform.kind === "desktop" ? startupTimeoutMs : stateLoadTimeoutMs,
        signal,
      );
    } catch (error) {
      if (signal?.aborted) return null;
      if (platform.kind === "web") {
        console.warn("The home host's catalog is not available yet.", error);
        return null;
      }
      const status = supervisor.get(LOCAL_HOST_ID).status;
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
    const { error } = acceptHostDescriptor(
      normalizeHostConnections(workspace.hostConnections),
      {
        connectionId: LOCAL_HOST_ID,
        descriptor: catalog.host,
        homeRoute: platform.homeRoute,
        labelOf: () => platform.homeLabel,
      },
    );
    if (error) {
      supervisor.set(LOCAL_HOST_ID, "incompatible", error);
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
    // SSH hosts still in Settings show their projects from the snapshot.
    const snapshotHostIds = [
      ...normalizeHostConnections(workspace.hostConnections).map(
        (host) => host.id,
      ),
      ...normalizeSshHosts(
        (workspace.settings as { sshHosts?: unknown } | undefined)?.sshHosts,
      ).map((host) => host.id),
    ];
    const state = decodePersistedState(
      mergeWorkspaceAndCatalog({
        catalog,
        hostId: LOCAL_HOST_ID,
        snapshotHostIds,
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
      const changes = takeWorkspaceChanges(next, sending.record, sending.hosts);
      if (!changes) continue;
      try {
        const storage = activeWorkspaceStorage ?? getPlatform().workspace;
        if (!(await storage.saveChanges(changes, workspaceBaselineOf(before))))
          throw new Error("Workspace write was refused.");
        if (generation !== loadGeneration || !savedWorkspace) return;
        savedWorkspace =
          savedWorkspace === before
            ? next
            : mergeCommittedChanges(savedWorkspace, next, changes);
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

  const rebasePeerRecord = (
    revision: WorkspaceRecord,
    accepted: PersistedIdeState,
    onlyRowProjectIds?: ReadonlySet<string>,
  ): WorkspaceRecord => {
    const next = copyWorkspaceRecord(revision);
    const record = recordWorkspace(accepted, { rows: true });
    if (!onlyRowProjectIds) {
      for (const [key, value] of record.config) {
        if (isPeerSharedConfigKey(key)) next.config.set(key, value);
      }
      next.savedPrompts = record.savedPrompts;
      next.savedPromptItems = record.savedPromptItems;
    }
    for (const [key, entry] of record.rows ?? []) {
      if (!onlyRowProjectIds || onlyRowProjectIds.has(entry.row.projectId)) {
        next.rows.set(key, entry);
      }
    }
    return next;
  };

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

    save(encoded, { hostIds, rows }) {
      if (!workspaceLoaded || !savedWorkspace) return;
      const record = recordWorkspace(encoded, { rows });
      // The raw workspace codec must still round-trip legacy records. Never
      // copy host credentials into a live save or erase an unimported record.
      record.config.delete("settings.mcpServers");
      desired = combineDesired(desired, {
        record,
        hosts: hostIds,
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

    peerProjectRows: () =>
      activeWorkspaceStorage?.subscribe
        ? loadedWorkspace.workspaceProjects
        : [],

    followPeers(flush, hasEdits, apply) {
      const storage = activeWorkspaceStorage;
      if (!storage?.subscribe || !workspaceLoaded) return;
      stopPeers?.();
      let stopped = false;
      let requested = false;
      let reading = false;
      const pull = async () => {
        requested = true;
        if (reading) return;
        reading = true;
        try {
          while (requested && !stopped) {
            requested = false;
            flush();
            while (writing) await writing;
            if (desired) return; // Never overwrite edits waiting for a retry.
            const revision = savedWorkspace;
            const generation = loadGeneration;
            const peer = await storage.load();
            if (
              writing ||
              generation !== loadGeneration ||
              revision !== savedWorkspace ||
              hasEdits()
            ) {
              requested = true;
              continue;
            }
            if (!revision || desired || stopped) return;
            loadedWorkspace = peer;
            const accepted = apply(peer);
            if (!accepted) continue;
            // Baseline the merged view including this tab's focus. The next
            // scheduled save must not echo a peer's layout back to the channel.
            if (
              !writing &&
              !desired &&
              !stopped &&
              savedWorkspace === revision
            ) {
              savedWorkspace = rebasePeerRecord(revision, accepted);
            }
          }
        } catch (error) {
          console.warn("Unable to refresh browser workspace.", error);
        } finally {
          reading = false;
        }
      };
      const refresh = () => void pull();
      const stopStorage = storage.subscribe(refresh);
      // Catch a write during startup or while the tab was frozen.
      const stopPageShow = onPageShow(refresh);
      refresh();
      const stop = () => {
        stopped = true;
        stopStorage();
        stopPageShow();
      };
      stopPeers = stop;
      return stop;
    },

    applyPeerRowsForNewProjects({
      hostId,
      priorProjectIds,
      getState,
      applyPatch,
    }) {
      if (!activeWorkspaceStorage?.subscribe) return false;
      const rows = loadedWorkspace.workspaceProjects;
      if (!rows.length) return false;
      const added = rows.filter(
        (row) =>
          row.hostId === hostId &&
          row.status === "open" &&
          !priorProjectIds.has(row.projectId),
      );
      if (!added.length) return false;
      const addedIds = new Set(added.map((row) => row.projectId));
      const patch = mergePeerWorkspace(
        getState(),
        { workspaceProjects: rows },
        () => true,
        addedIds,
      );
      if (!patch) return false;
      applyPatch(patch);
      // Rebase the adopted rows so the next scheduled save does not echo the
      // peer's open layout back into browser storage.
      if (savedWorkspace) {
        savedWorkspace = rebasePeerRecord(
          savedWorkspace,
          encodeIdeWorkspace(getState(), true),
          addedIds,
        );
      }
      return true;
    },

    dispose() {
      if (retry) timers.clearTimeout(retry);
      retry = undefined;
      stopPeers?.();
      stopPeers = undefined;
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
  options: { hostIds: ReadonlySet<string>; rows: boolean },
) => workspacePersistence.save(encoded, options);
export const peerProjectRows = () => workspacePersistence.peerProjectRows();
export const followWorkspacePeers = (
  flush: () => void,
  hasEdits: () => boolean,
  apply: (peer: PersistedWorkspace) => PersistedIdeState | undefined,
) => workspacePersistence.followPeers(flush, hasEdits, apply);
