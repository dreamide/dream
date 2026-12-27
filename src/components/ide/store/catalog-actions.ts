/**
 * Per-store owner of Host catalogs: loading, reloading, verifying identity
 * and ID collisions, tracking per-host baselines and diff sync, adopting
 * conflict projects in a single read, and forgetting a Host cleanly.
 *
 * Workspace fields (open or closed, per-project UI) stay this window's; a
 * project another client added arrives closed. Every project is stamped with
 * its host, which a host's own catalog does not say.
 */

import {
  acceptHostDescriptor,
  findCatalogIdCollisions,
  listHostChoices,
} from "@dream/desktop-shared/host-connections.js";
import type { AgentTurnEnding } from "@dream/protocol/agent-turn-contract.js";
import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import type { CatalogResponse } from "@dream/protocol/types/catalog.js";
import {
  type ClientPlatform,
  getClientPlatform,
} from "@/lib/connections/platform";
import { connectionSupervisor } from "@/lib/connections/runtime";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { chatTurnOutcomes } from "../chat-turn-outcome";
import {
  type CatalogBaselines,
  type CatalogBaselinesDependencies,
  createCatalogBaselines,
  createDefaultCatalogRoutes,
} from "./catalog-baselines";
import {
  forgetHostCapabilities,
  rememberHostCapabilities,
} from "./host-capabilities";
import { replaceHostActivity, setHostFlag } from "./host-chat-activity";
import { settingsForHost } from "./host-preferences";
import { homeHostAccepted } from "./host-settings-sync";
import {
  loadCatalog as defaultLoadCatalog,
  type WorkspacePersistence,
  workspacePersistence,
} from "./ide-store-persistence";
import type { IdeStoreGet, IdeStoreSet } from "./ide-store-types";
import { commitWorkspaceRemoval } from "./project-runtime-state";
import {
  createTerminalSessionOwner,
  type TerminalSessionOwner,
} from "./terminal-actions";
import * as workspace from "./workspace-document";

/**
 * The host that answered is not one this connection may load: another
 * host, one already open under another connection, an incompatible
 * protocol or colliding ids. Retrying the same route will not help.
 */
export class HostIdentityError extends Error {
  override name = "HostIdentityError";
}

/** The host catalog actions in the store (`IdeState`). */
export interface CatalogActions {
  /** Re-reads a host's whole catalog (after its host socket says to). */
  refreshHostCatalog: (hostId?: string) => Promise<void>;
}

/**
 * Host catalog changes made elsewhere (another client, the host itself):
 * upserted and removed projects and chats. Raw values; they are repaired
 * with the codec.
 */
export interface CatalogChanges {
  projects?: unknown[];
  removedProjectIds?: string[];
  chats?: unknown[];
  removedChatIds?: string[];
}

export interface HostCatalogLifecycle {
  accept(
    hostId: string,
    catalog: Pick<CatalogResponse, "host"> & Partial<CatalogResponse>,
  ): void;
  read(
    hostId: string,
    apply: (catalog: CatalogResponse) => void,
  ): Promise<void>;
  suspend(hostId: string): void;
  resume(hostId: string): void;
  refresh(hostId: string): Promise<void>;
  forget(hostId: string): void;
  hasBaseline(hostId: string): boolean;
  setIdentityRefusedHandler(
    handler: (hostId: string, error: HostIdentityError) => Promise<void> | void,
  ): void;
}

export interface CreateCatalogActionsDeps {
  /** Saves every slice now (the save scheduler in ide-store.ts). */
  persist: () => void;
  /** The Terminal session owner, which stops a removed Project's terminals. */
  terminals?: Pick<TerminalSessionOwner, "dropProject">;
  /** Optional custom baselines instance (defaults to a per-store instance). */
  baselines?: CatalogBaselines;
  /** Routes factory used when creating the internal baselines instance. */
  routesFor?: CatalogBaselinesDependencies["routesFor"];
  /** Reads a host's raw catalog over its transport. */
  loadCatalog?: typeof defaultLoadCatalog;
  /** Workspace persistence adapter for loaded workspace rows & peer adoption. */
  persistence?: Pick<
    WorkspacePersistence,
    "applyPeerRowsForNewProjects" | "getLoadedWorkspace"
  >;
  /** Client platform home route/label for host descriptor verification. */
  getPlatform?: () => Pick<ClientPlatform, "homeLabel" | "homeRoute">;
  /** Called when a refresh fails identity/collision verification. */
  onIdentityRefused?: (
    hostId: string,
    error: HostIdentityError,
  ) => Promise<void> | void;
  /** Hooks for capability tracking and home-host settings activation. */
  rememberCapabilities?: (hostId: string, capabilities?: string[]) => void;
  forgetCapabilities?: (hostId: string) => void;
  onHomeAccepted?: (capabilities?: string[]) => void;
}

const isRecordWithId = (
  value: unknown,
): value is Record<string, unknown> & { id: string } =>
  value !== null &&
  typeof value === "object" &&
  typeof (value as Record<string, unknown>).id === "string";

export const createCatalogActions = (
  set: IdeStoreSet,
  get: IdeStoreGet,
  {
    persist,
    terminals = createTerminalSessionOwner(set, get),
    baselines: providedBaselines,
    routesFor = createDefaultCatalogRoutes(),
    loadCatalog = defaultLoadCatalog,
    persistence = workspacePersistence,
    getPlatform = getClientPlatform,
    onIdentityRefused,
    rememberCapabilities = rememberHostCapabilities,
    forgetCapabilities = forgetHostCapabilities,
    onHomeAccepted = homeHostAccepted,
  }: CreateCatalogActionsDeps,
) => {
  const pending = new Map<
    string,
    { controller: AbortController; promise: Promise<void> }
  >();
  const suspended = new Set<string>();
  const connections = new Map<string, AbortController>();
  let identityRefusedHandler =
    onIdentityRefused ??
    ((hostId: string, error: HostIdentityError) => {
      if (hostId === LOCAL_HOST_ID) {
        connectionSupervisor.set(hostId, "incompatible", error.message);
      }
    });

  const connection = (hostId: string) => {
    let controller = connections.get(hostId);
    if (!controller) {
      controller = new AbortController();
      connections.set(hostId, controller);
    }
    return controller;
  };

  const readiness = (
    hostId: string,
    loaded: boolean,
    error?: string | null,
  ) => {
    if (hostId === LOCAL_HOST_ID) {
      set({ homeCatalog: { loaded, error: error ?? null } });
      return;
    }
    set((state) => {
      const host = state.hosts?.[hostId];
      if (!host) return state;
      return {
        hosts: {
          ...state.hosts,
          [hostId]: {
            ...host,
            loaded,
            ...(error !== undefined ? { error } : {}),
          },
        },
      };
    });
  };

  const labelOf = (connectionId: string) =>
    connectionId === LOCAL_HOST_ID
      ? getPlatform().homeLabel
      : (listHostChoices(get().hostConnections, get().settings.sshHosts).find(
          (host) => host.id === connectionId,
        )?.label ?? connectionId);

  const baselines =
    providedBaselines ??
    createCatalogBaselines({
      onConflicts: (hostId, conflicts) => {
        void adoptHostProjects(hostId, conflicts);
      },
      routesFor,
    });

  /**
   * Checks whose catalog this is before anything of it is applied, and
   * saves the connection's host the first time it is verified. Throws a
   * HostIdentityError for a catalog that must not be applied.
   */
  const accept = (
    hostId: string,
    catalog: Pick<CatalogResponse, "host"> & Partial<CatalogResponse>,
  ) => {
    const state = get();
    const accepted = acceptHostDescriptor(state.hostConnections, {
      connectionId: hostId,
      descriptor: catalog.host,
      homeRoute: getPlatform().homeRoute,
      labelOf,
    });
    if (accepted.error) throw new HostIdentityError(accepted.error);
    if (hostId !== LOCAL_HOST_ID) {
      const collisions = findCatalogIdCollisions({
        catalog,
        chats: state.chats,
        connectionId: hostId,
        projects: [...state.projects, ...state.closedProjects],
      });
      const count = collisions.projectIds.length + collisions.chatIds.length;
      if (count > 0) {
        throw new HostIdentityError(
          `“${labelOf(hostId)}” has ${count === 1 ? "a project or chat" : `${count} projects or chats`} with the same id as another host's here, as if its data were copied from that host. It was not loaded, so the two hosts are not mixed up.`,
        );
      }
    }
    if (accepted.connections !== state.hostConnections) {
      set({ hostConnections: accepted.connections });
    }
    rememberCapabilities(hostId, catalog.host?.capabilities);
    if (hostId === LOCAL_HOST_ID) onHomeAccepted(catalog.host?.capabilities);
  };

  /** Verify the host before reading the defaults used to decode its catalog. */
  const read = async (
    hostId: string,
    apply: (catalog: CatalogResponse) => void,
  ) => {
    const { signal } = connection(hostId);
    signal.throwIfAborted();
    const catalog = await loadCatalog(hostId, undefined, signal);
    signal.throwIfAborted();
    accept(hostId, catalog);
    if (hostId !== LOCAL_HOST_ID) {
      await get().refreshRemoteSettings?.(hostId);
      signal.throwIfAborted();
    }
    apply(catalog);
  };

  /** Applies host catalog changes made elsewhere to the store. */
  const applyCatalogChanges = (
    changes: CatalogChanges,
    hostId = LOCAL_HOST_ID,
  ) => {
    const state = get();
    if (!state.stateHydrated) return;
    const removal = workspace.applyCatalogChanges(
      state,
      settingsForHost(state, hostId),
      hostId,
      changes,
    );
    void commitWorkspaceRemoval(set, terminals, removal);

    // IndexedDB notification and catalog delivery are independent. Apply
    // any already received open rows for projects just introduced here and
    // rebase them so the next scheduled save does not echo them back.
    if (changes.projects?.length) {
      persistence.applyPeerRowsForNewProjects({
        applyPatch: set,
        getState: get,
        hostId,
        priorProjectIds: new Set(
          [...state.projects, ...state.closedProjects].map((p) => p.id),
        ),
      });
    }

    // The host has these now; they are not this window's to send back.
    const incomingIds = new Set(
      [...(changes.projects ?? []), ...(changes.chats ?? [])]
        .filter(isRecordWithId)
        .map((item) => item.id),
    );
    const isIncoming = (item: { id: string }) => incomingIds.has(item.id);
    const after = get();
    const sync = baselines.sync(hostId);
    sync.remember({
      chats: after.chats.filter(isIncoming),
      closedProjects: after.closedProjects.filter(isIncoming),
      projects: after.projects.filter(isIncoming),
    });
    sync.forget({
      chatIds: removal.removedChatIds,
      projectIds: removal.removedProjectIds,
    });
  };

  // What a listing says is going on now: the chats that run or wait.
  const setRunning = (
    hostId: string,
    catalog: Parameters<typeof replaceHostActivity>[2],
  ) => {
    set((state) => replaceHostActivity(state, hostId, catalog));
  };

  /** Applies a freshly loaded catalog into the store and establishes its baseline. */
  const applyLoadedCatalog = (hostId: string, catalog: CatalogResponse) => {
    const state = get();
    void commitWorkspaceRemoval(
      set,
      terminals,
      workspace.loadHostCatalog(state, settingsForHost(state, hostId), hostId, {
        catalog,
        workspaceProjects: persistence.getLoadedWorkspace().workspaceProjects,
      }),
    );
    baselines.adopt(hostId, get(), catalog.chats);
    setRunning(hostId, catalog);
  };

  /** Applies an already-fetched catalog as a reload against the host's baseline. */
  const applyReloadedCatalog = (hostId: string, catalog: CatalogResponse) => {
    setRunning(hostId, catalog);
    const state = get();
    const sync = baselines.sync(hostId);
    const catalogProjectIds = new Set(
      catalog.projects.filter(isRecordWithId).map((project) => project.id),
    );
    const catalogChatIds = new Set(
      catalog.chats.filter(isRecordWithId).map((chat) => chat.id),
    );
    // Only what the host had confirmed and no longer has is gone; a
    // change this window has not sent yet is not.
    applyCatalogChanges(
      {
        chats: catalog.chats,
        projects: catalog.projects,
        removedChatIds: state.chats
          .map((chat) => chat.id)
          .filter((id) => !catalogChatIds.has(id) && sync.isSynced("chat", id)),
        removedProjectIds: [...state.projects, ...state.closedProjects]
          .map((project) => project.id)
          .filter(
            (id) => !catalogProjectIds.has(id) && sync.isSynced("project", id),
          ),
      },
      hostId,
    );
    // Resets can miss transcript events, including edits at the same count.
    // Update unloaded counts in one pass; only read cached transcripts.
    const counts = new Map<string, number>();
    for (const chat of catalog.chats.filter(isRecordWithId)) {
      if (typeof chat.messageCount === "number")
        counts.set(chat.id, chat.messageCount);
      if (Object.hasOwn(state.messagesByChatId, chat.id))
        void get().applyCatalogTranscript(chat.id);
    }
    const after = get();
    let changed = false;
    const chats = after.chats.map((chat) => {
      const messageCount = counts.get(chat.id);
      if (
        messageCount === undefined ||
        messageCount === chat.messageCount ||
        Object.hasOwn(after.messagesByChatId, chat.id)
      )
        return chat;
      changed = true;
      return { ...chat, messageCount };
    });
    if (changed) set({ chats });
  };

  /**
   * Projects a host refused because it already has a project at that path:
   * each is replaced by the host's project, in the same place, with its
   * chats moved over, reconciling the rest of the catalog in the same read.
   */
  const adoptHostProjects = async (
    hostId: string,
    conflicts: { id: string; existingId: string }[],
  ): Promise<void> => {
    try {
      await read(hostId, (catalog) => {
        const hostProjects = new Map(
          catalog.projects
            .filter(isRecordWithId)
            .map((project) => [project.id, project]),
        );
        for (const { id, existingId } of conflicts) {
          const keptRow = hostProjects.get(existingId);
          if (!keptRow) continue;
          const state = get();
          void commitWorkspaceRemoval(
            set,
            terminals,
            workspace.adoptProject(
              state,
              settingsForHost(state, hostId),
              hostId,
              id,
              keptRow,
            ),
          );
        }
        persist();
        if (get().stateHydrated) {
          // Conflict reconciliation does not complete a connection refresh.
          applyReloadedCatalog(hostId, catalog);
        }
      });
    } catch (error) {
      console.warn(`Unable to read the catalog of host ${hostId}.`, error);
    }
  };

  /** A turn's settled ending reaches the outcome before its running flag clears. */
  const setHostTurnRunning = (
    hostId: string,
    chatId: string,
    running: boolean,
    ending?: AgentTurnEnding,
  ) => {
    const state = get();
    const next = setHostFlag(state.hostRunningChatIds, hostId, chatId, running);
    const awaiting = running
      ? state.hostAwaitingApprovalChatIds
      : setHostFlag(state.hostAwaitingApprovalChatIds, hostId, chatId, false);
    if (
      next === state.hostRunningChatIds &&
      awaiting === state.hostAwaitingApprovalChatIds
    )
      return;
    if (!running && ending && state.hostRunningChatIds[chatId] === hostId)
      chatTurnOutcomes.reportHostEnding(chatId, ending);
    set({ hostRunningChatIds: next, hostAwaitingApprovalChatIds: awaiting });
  };

  const setHostChatAwaitingApproval = (
    hostId: string,
    chatId: string,
    awaiting: boolean,
  ) => {
    const current = get().hostAwaitingApprovalChatIds;
    const next = setHostFlag(current, hostId, chatId, awaiting);
    if (next !== current) set({ hostAwaitingApprovalChatIds: next });
  };

  /** Loads a just-connected host's catalog into the store. */
  const loadHostCatalog = (hostId: string) =>
    read(hostId, (catalog) => applyLoadedCatalog(hostId, catalog));

  /**
   * Reloads a host's catalog against its baseline: what the host had
   * confirmed and no longer has leaves the store.
   */
  const reloadCatalog = async (hostId = LOCAL_HOST_ID) => {
    if (!get().stateHydrated) return;
    await read(hostId, (catalog) => applyReloadedCatalog(hostId, catalog));
  };

  const suspend = (hostId: string) => {
    suspended.add(hostId);
    connection(hostId).abort();
    pending.delete(hostId);
    readiness(hostId, false);
  };

  const resume = (hostId: string) => {
    suspended.delete(hostId);
    if (connection(hostId).signal.aborted)
      connections.set(hostId, new AbortController());
  };

  const forget = (hostId: string) => {
    connections.get(hostId)?.abort();
    connections.delete(hostId);
    pending.delete(hostId);
    suspended.delete(hostId);
    readiness(hostId, false);
    baselines.forget(hostId);
    // Ordinary disconnects retain confirmed preferences. Forgetting the
    // connection must also forget them, even if its id will be reused.
    if (get().remoteSettings?.[hostId]) {
      const { [hostId]: _removed, ...remoteSettings } = get().remoteSettings;
      set({ remoteSettings });
    }
    forgetCapabilities(hostId);
  };

  const refresh = (hostId: string): Promise<void> => {
    if (get().stateHydrated === false)
      return Promise.reject(new Error("The workspace has not loaded yet."));
    if (suspended.has(hostId))
      return Promise.reject(
        new DOMException("Host catalog load superseded.", "AbortError"),
      );
    const current = pending.get(hostId);
    if (current) return current.promise;
    const controller = connection(hostId);
    readiness(hostId, false, null);
    // Defer the load so synchronous host events also find the pending entry.
    const promise = Promise.resolve()
      .then(async () => {
        controller.signal.throwIfAborted();
        if (baselines.hasBaseline(hostId)) await reloadCatalog(hostId);
        else await loadHostCatalog(hostId);
        controller.signal.throwIfAborted();
        readiness(hostId, true, null);
        // What was read from the Host while it was away failed: read
        // its Projects' git and files again.
        for (const project of get().projects) {
          if (getProjectHostId(project) !== hostId) continue;
          get().bumpProjectGitRefreshKey?.(project.id);
          get().bumpProjectFilesRefreshKey?.(project.id);
        }
      })
      .catch(async (error: unknown) => {
        if (!controller.signal.aborted) {
          readiness(
            hostId,
            false,
            error instanceof Error ? error.message : String(error),
          );
          if (error instanceof HostIdentityError) {
            await identityRefusedHandler(hostId, error);
          }
        }
        throw error;
      })
      .finally(() => {
        if (pending.get(hostId)?.controller === controller)
          pending.delete(hostId);
      });
    pending.set(hostId, { controller, promise });
    return promise;
  };

  const lifecycle: HostCatalogLifecycle = {
    accept,
    forget,
    hasBaseline: (hostId) => baselines.hasBaseline(hostId),
    read,
    refresh,
    resume,
    setIdentityRefusedHandler(handler) {
      identityRefusedHandler = handler;
    },
    suspend,
  };

  const actions: CatalogActions = {
    refreshHostCatalog: (hostId = LOCAL_HOST_ID) => refresh(hostId),
  };

  return {
    actions,
    adoptHostProjects,
    /** Verify an ambiguous write without reloading unrelated unsaved projects. */
    async verifyProjectFolder(hostId: string, id: string, path: string) {
      let saved = false;
      await read(hostId, ({ projects }) => {
        const row = projects.find((item) => item.id === id);
        const state = get();
        const current = [...state.projects, ...state.closedProjects].find(
          (item) => item.id === id && getProjectHostId(item) === hostId,
        );
        if (!current) return;
        saved = row?.path === path;
        if (row && row.path !== current.path && !saved) {
          applyCatalogChanges({ projects: [row] }, hostId);
        } else if (!row && baselines.sync(hostId).isSynced("project", id)) {
          applyCatalogChanges({ removedProjectIds: [id] }, hostId);
        }
      });
      return saved;
    },
    // Only resume or a catalog read can establish a connection. A late
    // Provider request cannot recreate a forgotten Host.
    connectionSignal: (hostId: string) =>
      connections.get(hostId)?.signal ?? AbortSignal.abort(),
    acceptHomeCatalog(catalog: CatalogResponse, signal: AbortSignal) {
      if (signal.aborted) return;
      accept(LOCAL_HOST_ID, catalog);
      // A socket reset waiting on hydration can have started its refresh
      // synchronously when the workspace was restored.
      if (!signal.aborted && !pending.has(LOCAL_HOST_ID))
        readiness(LOCAL_HOST_ID, true, null);
    },
    applyCatalogChanges,
    baselines,
    forget,
    lifecycle,
    loadHostCatalog,
    reloadCatalog,
    setHostChatAwaitingApproval,
    setHostTurnRunning,
    setIdentityRefusedHandler: lifecycle.setIdentityRefusedHandler,
  };
};

/** The store's host catalogs: its action, baselines, lifecycle, and wiring. */
export type HostCatalog = ReturnType<typeof createCatalogActions>;
