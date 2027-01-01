import type { AgentTurnEnding } from "@dream/protocol/agent-turn-contract.js";
import {
  hostProtocolProblem,
  matchesPinnedIdentity,
} from "@dream/protocol/host-verification.js";
import type { CatalogResponse } from "@dream/protocol/types/catalog.js";
import { connectionSupervisor } from "@/lib/connections/runtime";
import { invalidateProviderCatalogs } from "../chat/provider-catalog";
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
  refreshHostCatalog: () => Promise<void>;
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
    catalog: Pick<CatalogResponse, "host"> & Partial<CatalogResponse>,
  ): void;
  read(apply: (catalog: CatalogResponse) => void): Promise<void>;
  suspend(): void;
  resume(): void;
  refresh(): Promise<void>;
  forget(): void;
  hasBaseline(): boolean;
  setIdentityRefusedHandler(
    handler: (error: HostIdentityError) => Promise<void> | void,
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
  persistence?: Pick<WorkspacePersistence, "getLoadedWorkspace">;
  /** Client platform home route/label for host descriptor verification. */
  /** Called when a refresh fails identity/collision verification. */
  onIdentityRefused?: (error: HostIdentityError) => Promise<void> | void;
  /** Hooks for capability tracking and home-host settings activation. */
  rememberCapabilities?: (capabilities?: string[]) => void;
  forgetCapabilities?: () => void;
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
    onIdentityRefused,
    rememberCapabilities = rememberHostCapabilities,
    forgetCapabilities = forgetHostCapabilities,
    onHomeAccepted = homeHostAccepted,
  }: CreateCatalogActionsDeps,
) => {
  let pending:
    | { controller: AbortController; promise: Promise<void> }
    | undefined;
  let generation = new AbortController();
  let pinned: { hostId: string; fingerprint?: string | null } | undefined;
  let identityRefusedHandler =
    onIdentityRefused ??
    ((error: HostIdentityError) =>
      connectionSupervisor.set("incompatible", error.message));
  const readiness = (loaded: boolean, error: string | null = null) =>
    set({ homeCatalog: { loaded, error } });
  const baselines =
    providedBaselines ??
    createCatalogBaselines({
      onConflicts: (conflicts) => {
        void adoptHostProjects(conflicts);
      },
      routesFor,
    });

  /**
   * Checks whose catalog this is before anything of it is applied, and
   * saves the connection's host the first time it is verified. Throws a
   * HostIdentityError for a catalog that must not be applied.
   */
  const accept = (
    catalog: Pick<CatalogResponse, "host"> & Partial<CatalogResponse>,
  ) => {
    const descriptor = catalog.host;
    const problem = hostProtocolProblem(descriptor?.hostProtocolVersion);
    if (problem) throw new HostIdentityError(problem);
    if (pinned && !matchesPinnedIdentity(pinned, descriptor))
      throw new HostIdentityError(
        "The Host identity changed. Restart Dream to verify the connection.",
      );
    if (descriptor?.hostId)
      pinned = {
        hostId: descriptor.hostId,
        fingerprint: descriptor.fingerprint,
      };
    rememberCapabilities(catalog.host?.capabilities);
    onHomeAccepted(catalog.host?.capabilities);
  };

  /** Verify the host before reading the defaults used to decode its catalog. */
  const read = async (apply: (catalog: CatalogResponse) => void) => {
    const { signal } = generation;
    signal.throwIfAborted();
    const catalog = await loadCatalog(undefined, signal);
    signal.throwIfAborted();
    accept(catalog);
    apply(catalog);
  };

  /** Applies host catalog changes made elsewhere to the store. */
  const applyCatalogChanges = (changes: CatalogChanges) => {
    const state = get();
    if (!state.stateHydrated) return;
    const removal = workspace.applyCatalogChanges(
      state,
      state.settings,

      changes,
    );
    void commitWorkspaceRemoval(set, terminals, removal);

    // The host has these now; they are not this window's to send back.
    const incomingIds = new Set(
      [...(changes.projects ?? []), ...(changes.chats ?? [])]
        .filter(isRecordWithId)
        .map((item) => item.id),
    );
    const isIncoming = (item: { id: string }) => incomingIds.has(item.id);
    const after = get();
    const sync = baselines.sync();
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
  const setRunning = (catalog: Parameters<typeof replaceHostActivity>[1]) => {
    set((state) => replaceHostActivity(state, catalog));
  };

  /** Applies a freshly loaded catalog into the store and establishes its baseline. */
  const applyLoadedCatalog = (catalog: CatalogResponse) => {
    const state = get();
    void commitWorkspaceRemoval(
      set,
      terminals,
      workspace.loadHostCatalog(state, state.settings, {
        catalog,
        workspaceProjects: persistence.getLoadedWorkspace().workspaceProjects,
      }),
    );
    baselines.adopt(get(), catalog.chats);
    setRunning(catalog);
  };

  /** Applies an already-fetched catalog as a reload against the host's baseline. */
  const applyReloadedCatalog = (catalog: CatalogResponse) => {
    setRunning(catalog);
    const state = get();
    const sync = baselines.sync();
    const catalogProjectIds = new Set(
      catalog.projects.filter(isRecordWithId).map((project) => project.id),
    );
    const catalogChatIds = new Set(
      catalog.chats.filter(isRecordWithId).map((chat) => chat.id),
    );
    // Only what the host had confirmed and no longer has is gone; a
    // change this window has not sent yet is not.
    applyCatalogChanges({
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
    });
    // Resets can miss transcript events, including edits at the same count.
    // Update unloaded counts in one pass; only read cached transcripts.
    const after = get();
    const activeProject = after.projects.find(
      (project) => project.id === after.activeProjectId,
    );
    const visibleChatIds = new Set(
      activeProject
        ? [
            ...activeProject.ui.openChatIds,
            ...(activeProject.ui.activeChatId
              ? [activeProject.ui.activeChatId]
              : []),
          ]
        : [],
    );
    const activeTranscripts: Promise<void>[] = [];
    const counts = new Map<string, number>();
    for (const chat of catalog.chats.filter(isRecordWithId)) {
      if (typeof chat.messageCount === "number")
        counts.set(chat.id, chat.messageCount);
      if (Object.hasOwn(state.messagesByChatId, chat.id)) {
        const refreshTranscript = get().applyCatalogTranscript(chat.id);
        if (visibleChatIds.has(chat.id)) {
          activeTranscripts.push(refreshTranscript);
        }
      }
    }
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
    return activeTranscripts;
  };

  /**
   * Projects a host refused because it already has a project at that path:
   * each is replaced by the host's project, in the same place, with its
   * chats moved over, reconciling the rest of the catalog in the same read.
   */
  const adoptHostProjects = async (
    conflicts: { id: string; existingId: string }[],
  ): Promise<void> => {
    try {
      await read((catalog) => {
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
              state.settings,

              id,
              keptRow,
            ),
          );
        }
        persist();
        if (get().stateHydrated) {
          // Conflict reconciliation does not complete a connection refresh.
          applyReloadedCatalog(catalog);
        }
      });
    } catch (error) {
      console.warn(`Unable to read the catalog.`, error);
    }
  };

  /** A turn's settled ending reaches the outcome before its running flag clears. */
  const setHostTurnRunning = (
    chatId: string,
    running: boolean,
    ending?: AgentTurnEnding,
  ) => {
    const state = get();
    const next = setHostFlag(state.hostRunningChatIds, chatId, running);
    const awaiting = running
      ? state.hostAwaitingApprovalChatIds
      : setHostFlag(state.hostAwaitingApprovalChatIds, chatId, false);
    if (
      next === state.hostRunningChatIds &&
      awaiting === state.hostAwaitingApprovalChatIds
    )
      return;
    if (!running && ending && state.hostRunningChatIds[chatId])
      chatTurnOutcomes.reportHostEnding(chatId, ending);
    set({ hostRunningChatIds: next, hostAwaitingApprovalChatIds: awaiting });
  };

  const setHostChatAwaitingApproval = (chatId: string, awaiting: boolean) => {
    const current = get().hostAwaitingApprovalChatIds;
    const next = setHostFlag(current, chatId, awaiting);
    if (next !== current) set({ hostAwaitingApprovalChatIds: next });
  };

  /** Loads a just-connected host's catalog into the store. */
  const loadHostCatalog = () => read((catalog) => applyLoadedCatalog(catalog));

  /**
   * Reloads a host's catalog against its baseline: what the host had
   * confirmed and no longer has leaves the store.
   */
  const reloadCatalog = async () => {
    if (!get().stateHydrated) return;
    let activeTranscripts: Promise<void>[] = [];
    await read((catalog) => {
      activeTranscripts = applyReloadedCatalog(catalog);
    });
    if (activeTranscripts.length > 0) {
      await Promise.allSettled(activeTranscripts);
    }
  };

  const suspend = () => {
    generation.abort();
    pending = undefined;
    readiness(false);
  };
  const resume = () => {
    if (generation.signal.aborted) generation = new AbortController();
  };
  const forget = () => {
    suspend();
    set({ planUsage: {} });
    baselines.forget();
    forgetCapabilities();
  };
  const refresh = (): Promise<void> => {
    if (get().stateHydrated === false)
      return Promise.reject(new Error("The workspace has not loaded yet."));
    if (generation.signal.aborted)
      return Promise.reject(
        new DOMException("Host catalog load superseded.", "AbortError"),
      );
    const current = pending;
    if (current) return current.promise;
    const controller = generation;
    readiness(false, null);
    // Defer the load so synchronous host events also find the pending entry.
    const promise = Promise.resolve()
      .then(async () => {
        controller.signal.throwIfAborted();
        if (baselines.hasBaseline()) await reloadCatalog();
        else await loadHostCatalog();
        controller.signal.throwIfAborted();
        invalidateProviderCatalogs();
        readiness(true, null);
        // What was read from the Host while it was away failed: read
        // its Projects' git and files again.
        for (const project of get().projects) {
          get().bumpProjectGitRefreshKey?.(project.id);
          get().bumpProjectFilesRefreshKey?.(project.id);
        }
      })
      .catch(async (error: unknown) => {
        if (!controller.signal.aborted) {
          readiness(
            false,
            error instanceof Error ? error.message : String(error),
          );
          if (error instanceof HostIdentityError) {
            await identityRefusedHandler(error);
          }
        }
        throw error;
      })
      .finally(() => {
        if (pending?.controller === controller) pending = undefined;
      });
    pending = { controller, promise };
    return promise;
  };

  const lifecycle: HostCatalogLifecycle = {
    accept,
    forget,
    hasBaseline: () => baselines.hasBaseline(),
    read,
    refresh,
    resume,
    setIdentityRefusedHandler(handler) {
      identityRefusedHandler = handler;
    },
    suspend,
  };

  const actions: CatalogActions = {
    refreshHostCatalog: () => refresh(),
  };

  return {
    actions,
    adoptHostProjects,
    /** Verify an ambiguous write without reloading unrelated unsaved projects. */
    async verifyProjectFolder(id: string, path: string) {
      let saved = false;
      await read(({ projects }) => {
        const row = projects.find((item) => item.id === id);
        const state = get();
        const current = [...state.projects, ...state.closedProjects].find(
          (item) => item.id === id,
        );
        if (!current) return;
        saved = row?.path === path;
        if (row && row.path !== current.path && !saved) {
          applyCatalogChanges({ projects: [row] });
        } else if (!row && baselines.sync().isSynced("project", id)) {
          applyCatalogChanges({ removedProjectIds: [id] });
        }
      });
      return saved;
    },
    // Only resume or a catalog read can establish a connection. A late
    // Provider request cannot recreate a forgotten Host.
    connectionSignal: () => generation.signal,
    acceptHomeCatalog(catalog: CatalogResponse, signal: AbortSignal) {
      if (signal.aborted) return;
      accept(catalog);
      // A socket reset waiting on hydration can have started its refresh
      // synchronously when the workspace was restored.
      if (!signal.aborted && !pending) readiness(true, null);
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
