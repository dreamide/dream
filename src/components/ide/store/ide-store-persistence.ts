import {
  acceptHostDescriptor,
  normalizeHostConnections,
} from "@dream/desktop-shared/host-connections.js";
import {
  createEmptyPersistedState,
  decodePersistedState,
  mergeWorkspaceAndCatalog,
  normalizeSshHosts,
} from "@dream/desktop-shared/persisted-state-codec.js";
import type { CatalogResponse } from "@dream/protocol/types/catalog.js";
import type { UIMessage } from "ai";
import { ApiError, apiClient } from "@/lib/api-client";
import { getClientPlatform } from "@/lib/connections/platform";
import { connectionSupervisor } from "@/lib/connections/runtime";
import type { WorkspaceStorage } from "@/lib/connections/workspace-storage";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { SHOWN_PROJECT_KINDS } from "@/lib/host-socket";
import type { PersistedIdeState, PersistedWorkspace } from "@/types/ide";
import {
  copyWorkspaceRecord,
  recordLoadedWorkspace,
  recordWorkspace,
  takeWorkspaceChanges,
  type WorkspaceRecord,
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

/**
 * Whether this window loaded the workspace. Until it has, it saves nothing:
 * a window that could not load holds defaults, and saving them would
 * overwrite the user's settings and projects with them.
 */
let workspaceLoaded = false;

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
};

/** The workspace as loaded, for merging SSH hosts' catalogs later. */
let loadedWorkspace: PersistedWorkspace = { workspaceProjects: [] };
export const getLoadedWorkspace = () => loadedWorkspace;

/**
 * What the main process holds of the workspace, as of this window's last
 * save (the load at first): what the next save is compared against.
 */
let savedWorkspace: WorkspaceRecord | null = null;
/** The storage that loaded this session's workspace, pinned for its saves. */
let activeWorkspaceStorage: WorkspaceStorage | null = null;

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
 * The workspace (from the main process) merged with the local host's
 * catalog, decoded once with the shared codec. The workspace loads first:
 * the main process answers it only after pending writes have landed, so
 * the catalog read that follows sees them too. SSH hosts' projects join
 * when their hosts connect (connectHost).
 */
export const loadPersistedIdeState = async (): Promise<StartupState> => {
  for (let attempt = 1; attempt <= STARTUP_LOAD_ATTEMPTS; attempt += 1) {
    try {
      const loaded = await loadOnce();
      workspaceLoaded = true;
      return { ...loaded, workspaceLoaded };
    } catch (error) {
      console.warn(
        `Unable to load persisted Dream state (attempt ${attempt} of ${STARTUP_LOAD_ATTEMPTS}).`,
        error,
      );
    }
  }
  // Shown empty, and never saved: the user's data is still on disk for the
  // next start.
  return {
    homeCatalog: null,
    state: createEmptyPersistedState(),
    workspaceLoaded: false,
  };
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

/**
 * An offline detached host can join later, just like a browser client’s
 * home host. Keep retrying genuine catalog or workspace read failures.
 */
const loadHomeCatalog = async (
  workspace: PersistedWorkspace,
): Promise<CatalogResponse | null> => {
  const platform = getClientPlatform();
  if (platform.kind === "desktop") {
    try {
      return await loadCatalog(LOCAL_HOST_ID, STARTUP_LOAD_TIMEOUT_MS);
    } catch (error) {
      const status = connectionSupervisor.get(LOCAL_HOST_ID).status;
      if (
        platform.desktop?.hostMode === "detached" &&
        error instanceof ApiError &&
        error.status === 503 &&
        (status === "offline" || status === "reconnecting")
      )
        return null;
      throw error;
    }
  }
  let catalog: CatalogResponse;
  try {
    catalog = await loadCatalog(LOCAL_HOST_ID, STATE_LOAD_TIMEOUT_MS);
  } catch (error) {
    console.warn("The home host's catalog is not available yet.", error);
    return null;
  }
  // Whose catalog this is, before any of it is shown: the origin may now
  // serve another host than the one this client paired with.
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
    connectionSupervisor.set(LOCAL_HOST_ID, "incompatible", error);
    return null;
  }
  return catalog;
};

const loadOnce = async (): Promise<{
  homeCatalog: CatalogResponse | null;
  state: PersistedIdeState;
}> => {
  const storage = getClientPlatform().workspace;
  activeWorkspaceStorage = storage;
  {
    const workspace = await withTimeout(
      storage.load(),
      STARTUP_LOAD_TIMEOUT_MS,
      "Timed out loading persisted Dream state.",
    );
    loadedWorkspace = workspace;
    savedWorkspace = recordLoadedWorkspace(workspace);
    const loadedCatalog = await loadHomeCatalog(workspace);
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
  }
};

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
 * Saves what changed in the workspace part of `encoded` to the main
 * process: config keys, saved prompts and, with `rows`, a row per project
 * (`encoded` must then hold the chats: a project's UI is checked against
 * them). Rows describe each of `hostIds` completely, the hosts with a
 * catalog baseline; any other host (not connected this session) only has
 * its rows moved.
 */
type DesiredWorkspace = {
  record: ReturnType<typeof recordWorkspace>;
  hosts: ReadonlySet<string>;
};
let desired: DesiredWorkspace | undefined;
let writing: Promise<void> | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let failures = 0;

function combine(
  earlier: DesiredWorkspace | undefined,
  later: DesiredWorkspace,
): DesiredWorkspace {
  if (!earlier || later.record.rows) return later;
  return {
    record: { ...later.record, rows: earlier.record.rows },
    hosts: earlier.hosts,
  };
}

// Keep a single latest snapshot while a write is in flight. Only a
// successful commit advances the baseline, including when IPC returns false.
async function drainWorkspace() {
  while (desired && savedWorkspace) {
    const sending: DesiredWorkspace = desired;
    desired = undefined;
    const before = savedWorkspace;
    const next = copyWorkspaceRecord(before);
    const changes = takeWorkspaceChanges(next, sending.record, sending.hosts);
    if (!changes) continue;
    try {
      const storage = activeWorkspaceStorage ?? getClientPlatform().workspace;
      if (!(await storage.saveChanges(changes, before)))
        throw new Error("Workspace write was refused.");
      if (savedWorkspace !== before) return;
      savedWorkspace = next;
      failures = 0;
    } catch (error) {
      if (savedWorkspace !== before) return;
      desired = desired ? combine(sending, desired) : sending;
      console.warn("Unable to save the Dream workspace.", error);
      if (++failures <= 5)
        retry = setTimeout(startWrite, 500 * 2 ** (failures - 1));
      return;
    }
  }
}
function startWrite() {
  if (retry) clearTimeout(retry);
  retry = undefined;
  if (writing) return;
  writing = drainWorkspace().finally(() => {
    writing = undefined;
    if (desired && !retry && failures <= 5) startWrite();
  });
}

export const savePersistedWorkspace = (
  encoded: PersistedIdeState,
  { hostIds, rows }: { hostIds: ReadonlySet<string>; rows: boolean },
) => {
  if (!workspaceLoaded || !savedWorkspace) return;
  const record = recordWorkspace(encoded, { rows });
  // The raw workspace codec must still round-trip legacy records. Never
  // copy host credentials into a live save or erase an unimported record.
  record.config.delete("settings.mcpServers");
  desired = combine(desired, {
    record,
    hosts: hostIds,
  });
  if (failures > 5) failures = 0;
  startWrite();
};

// A new project's workspace row may arrive before its host catalog event.
export const peerProjectRows = () =>
  activeWorkspaceStorage?.subscribe ? loadedWorkspace.workspaceProjects : [];

/** Peer notices carry no data. Flush local edits, then read the latest
 * committed state. Repeat if edits arrived while reading it. */
export function followWorkspacePeers(
  flush: () => void,
  hasEdits: () => boolean,
  apply: (peer: PersistedWorkspace) => PersistedIdeState | undefined,
) {
  const storage = activeWorkspaceStorage;
  if (!storage?.subscribe || !workspaceLoaded || typeof window === "undefined")
    return;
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
        const peer = await storage.load();
        if (writing || revision !== savedWorkspace || hasEdits()) {
          requested = true;
          continue;
        }
        if (!revision || desired || stopped) return;
        loadedWorkspace = peer;
        const accepted = apply(peer);
        if (!accepted) continue;
        // Baseline the merged view including this tab's focus. The next
        // scheduled save must not echo a peer's layout back to the channel.
        const record = recordWorkspace(accepted, { rows: true });
        for (const [key, value] of record.config) {
          if (
            key === "chatSort" ||
            (key.startsWith("settings.") && key !== "settings.mcpServers")
          )
            revision.config.set(key, value);
        }
        revision.savedPrompts = record.savedPrompts;
        for (const [key, entry] of record.rows ?? [])
          revision.rows.set(key, entry);
      }
    } catch (error) {
      console.warn("Unable to refresh browser workspace.", error);
    } finally {
      reading = false;
    }
  };
  const refresh = () => void pull();
  const stop = storage.subscribe(refresh);
  // Catch a write during startup or while the tab was frozen.
  window.addEventListener("pageshow", refresh);
  refresh();
  return () => {
    stopped = true;
    stop();
    window.removeEventListener("pageshow", refresh);
  };
}
