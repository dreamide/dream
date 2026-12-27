import { plainPersistedFieldsOf } from "@dream/desktop-shared/persisted-state-codec.js";
import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import { create } from "zustand";
import { apiClient } from "@/lib/api-client";
import { createChatQueues } from "@/lib/chat-queue";
import { setHomeConnectionForgetHandler } from "@/lib/connections/forget";
import {
  connectionRecovery,
  connectionSupervisor,
} from "@/lib/connections/runtime";
import { LOCAL_HOST_ID, setHostResolver } from "@/lib/host-routing";
import { DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import { projectScope } from "@/lib/project-resource-cache";
import { chatDrafts } from "./chat/chat-drafts";
import { createFileEditorSessions } from "./file-editor-session";
import { findProjectForPath, getChatsForProject } from "./ide-state";
import { createBrowserActions } from "./store/browser-actions";
import { createCatalogActions } from "./store/catalog-actions";
import { createChatActions } from "./store/chat-actions";
import { createChatNavigation } from "./store/chat-navigation";
import { followConnections } from "./store/connection-follow";
import { createGitWriteActions } from "./store/git-write-actions";
import {
  getBrowserTabsForProject,
  resolveActiveBrowserTab,
} from "./store/helpers";
import { createHostActions } from "./store/host-actions";
import { watchHostCatalog } from "./store/host-catalog-watch";
import { replaceHostActivity } from "./store/host-chat-activity";
import { createHostReach } from "./store/host-reach";
import { configureHomeHostSettings } from "./store/host-settings-sync";
import {
  encodeIdeWorkspace,
  followWorkspacePeers,
  getLoadedWorkspace,
  loadPersistedIdeState,
  savePersistedWorkspace,
  workspacePersistence,
} from "./store/ide-store-persistence";
import type { IdeState, IdeStoreSet } from "./store/ide-store-types";
import { createPanelActions } from "./store/panel-actions";
import { createProjectFolderChange } from "./store/project-folder";
import { createProjectLifecycleActions } from "./store/project-lifecycle-actions";
import { readCachedProviderModels } from "./store/provider-model-cache";
import { createRuntimeActions } from "./store/runtime-actions";
import {
  browserSaveTimers,
  createSaveScheduler,
  type SaveSlice,
} from "./store/save-scheduler";
import { createSavedPromptActions } from "./store/saved-prompt-actions";
import {
  createSettingsActions,
  settleSettings,
} from "./store/settings-actions";
import { createStandaloneChatActions } from "./store/standalone-chat-actions";
import { createStashActions } from "./store/stash-actions";
import {
  createTerminalActions,
  createTerminalSessionOwner,
} from "./store/terminal-actions";
import { createTranscriptCache } from "./store/transcript-cache";
import * as workspace from "./store/workspace-document";
import { mergePeerWorkspace } from "./store/workspace-peers";
import { createWorktreeActions } from "./store/worktree-actions";

// What one store module calls in another is passed to it here, not read
// from the store: the owners below are built before the store and reach it
// at each call.
const getStore = () => useIdeStore.getState();
const setStore: IdeStoreSet = (update) => useIdeStore.setState(update);

/** Saves every slice now (the save scheduler, below). */
const persist = () => saveScheduler.saveAll();
let stopPeers: (() => void) | undefined;

export const chatQueues = createChatQueues(apiClient);

const fileEditorSessionDeps = {
  api: apiClient,
  getProjectScope: (projectId: string) => {
    const project = useIdeStore
      .getState()
      .projects.find((item) => item.id === projectId);
    return project ? projectScope(project) : null;
  },
  onSaved: (projectId: string) =>
    useIdeStore.getState().bumpProjectGitRefreshKey(projectId),
};

/** Each open project's Files panel tabs and drafts (file-editor-session.ts). */
export const fileEditorSessions = createFileEditorSessions(
  fileEditorSessionDeps,
);

/** Every Terminal session's state, kept together (store/terminal-actions.ts). */
export const terminalSessionOwner = createTerminalSessionOwner(
  (update) => useIdeStore.setState(update),
  () => useIdeStore.getState(),
);

/**
 * The hosts' catalogs in this window: applying them, their baselines, and
 * their readiness (store/catalog-actions.ts).
 */
const hostCatalog = createCatalogActions(setStore, getStore, {
  persist,
  terminals: terminalSessionOwner,
});
export const hostCatalogBaselines = hostCatalog.baselines;

const transcriptCache = createTranscriptCache(
  () => useIdeStore.getState(),
  (state) => useIdeStore.setState(state),
  persist,
  (chatId, messages, mergeOnly) =>
    hostCatalog.baselines.saveTranscript(chatId, messages, mergeOnly),
);

/** SSH and paired hosts' connections (store/host-actions.ts). */
const hostConnections = createHostActions(setStore, getStore, {
  catalogs: hostCatalog.lifecycle,
  persist,
  terminals: terminalSessionOwner,
});

/** Reaching each Host and following host state (store/host-reach.ts). */
export const hostReach = createHostReach(() => useIdeStore.getState(), {
  setHostStatus: hostConnections.setHostStatus,
  watchCatalog: (hostId, store) =>
    watchHostCatalog(hostId, store, hostCatalog, chatQueues),
});

export const changeProjectFolder = createProjectFolderChange(getStore, {
  api: apiClient,
  catalog: hostCatalog.baselines,
  hasDrafts: (id) => fileEditorSessions.dirty(id).length > 0,
  hosts: hostReach,
});

// Deduplicates concurrent hydration requests (e.g. App pre-warming hydration in
// parallel with locale messages before IdeShell mounts).
let activeHydration: Promise<void> | null = null;

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useIdeStore = create<IdeState>((set, get, store) => ({
  // ── Persisted state ─────────────────────────────────────────────────
  ...plainPersistedFieldsOf({}),
  projects: [],
  closedProjects: [],
  activeProjectId: null,
  savedPrompts: [],
  chats: [],
  settings: DEFAULT_SETTINGS,
  remoteSettings: {},
  remoteProviders: {},
  messagesByChatId: {},
  transcriptPageByChatId: {},

  // ── Runtime state ───────────────────────────────────────────────────
  streamingChatIds: {},
  sendingChatIds: {},
  hostRunningChatIds: {},
  hostAwaitingApprovalChatIds: {},
  hosts: {},
  activeHostId: LOCAL_HOST_ID,
  lastActiveProjectIdByHost: {},
  awaitingAnswerChatIds: {},
  titleGeneratingChatIds: {},
  draftChatIdByProject: {},
  terminalStatus: {},
  terminalTransport: {},
  terminalShell: {},
  terminalSessionNames: {},
  nextTerminalOrdinalByProject: {},
  projectTerminalSessionIds: {},
  activeTerminalSessionIdByProject: {},
  projectGitPanelTabByProject: {},
  outputPanelOpen: false,
  browserStatusByTab: {},
  browserTabsByProject: {},
  activeBrowserTabIdByProject: {},
  agentBrowserTabIdsByProject: {},
  projectGitRefreshKeys: {},
  gitWriteByProject: {},
  projectFilesRefreshKeys: {},
  projectFileSearchRequests: {},
  stateHydrated: false,
  homeCatalog: { loaded: false, error: null },
  persistenceBlocked: false,
  isMacOs: false,
  isElectron: false,
  appReady: false,

  // ── Settings dialog state ───────────────────────────────────────────
  settingsOpen: false,
  settingsSection: "appearance",
  modelSearchQuery: "",
  // Seeded from the last session so pickers are complete before the first
  // fetch returns; `refreshProviderModels` still runs on startup.
  providerModels: readCachedProviderModels(),
  cliLatestVersions: {},
  cliUpgrades: {},

  // ── Getters ─────────────────────────────────────────────────────────
  getActiveProject: () => {
    const { activeProjectId, projects } = get();
    return projects.find((project) => project.id === activeProjectId) ?? null;
  },

  getChatsForProject: (projectId) => {
    const { chats } = get();
    return getChatsForProject(chats, projectId);
  },

  getActiveChat: () => {
    const { getActiveProject, chats } = get();
    const project = getActiveProject();
    if (!project) {
      return null;
    }

    const activeChatId = project.ui.activeChatId;
    return (
      chats.find(
        (chat) =>
          chat.projectId === project.id &&
          chat.id === activeChatId &&
          chat.deletedAt === null,
      ) ?? null
    );
  },

  getBrowserTabs: (projectId) => {
    const { browserTabsByProject } = get();
    return getBrowserTabsForProject(browserTabsByProject, projectId);
  },

  getActiveBrowserTab: (projectId) => {
    const state = get();
    const targetProjectId = projectId ?? state.getActiveProject()?.id ?? null;
    const tabs = getBrowserTabsForProject(
      state.browserTabsByProject,
      targetProjectId,
    );
    const activeTabId = targetProjectId
      ? state.activeBrowserTabIdByProject[targetProjectId]
      : null;
    return resolveActiveBrowserTab(tabs, activeTabId);
  },

  // ── Actions: projects and chats ─────────────────────────────────────
  ...createChatNavigation(store, hostReach, terminalSessionOwner),
  ...createProjectLifecycleActions(set, get, {
    hosts: hostReach,
    confirmClose: (id) => fileEditorSessions.confirmClose(id),
    persist,
    terminals: terminalSessionOwner,
  }),
  ...createWorktreeActions(set, get, {
    catalog: hostCatalog,
    ensureProject: hostCatalog.baselines.ensureProject,
    persistTranscript: transcriptCache.persistMessagesForChat,
    terminals: terminalSessionOwner,
  }),
  ...createStandaloneChatActions(set, get, {
    reach: hostReach,
    terminals: terminalSessionOwner,
  }),
  ...createGitWriteActions(set, get),
  ...createChatActions(set, get, {
    persist,
    persistTranscript: transcriptCache.persistMessagesForChat,
    terminals: terminalSessionOwner,
  }),
  ...createStashActions(set, get),
  ...createSavedPromptActions(set, get),

  // ── Actions: panels ─────────────────────────────────────────────────
  ...createPanelActions(set, get, {
    fileEditor: fileEditorSessions,
    terminals: terminalSessionOwner,
  }),

  // ── Actions: settings ───────────────────────────────────────────────
  ...createSettingsActions(set, get, {
    connectionSignal: hostCatalog.connectionSignal,
  }),

  // ── Actions: runtime ────────────────────────────────────────────────
  ...createRuntimeActions(set),
  ...createBrowserActions(set),
  ...createTerminalActions(set, get, terminalSessionOwner),

  // ── Actions: hydration & persistence ────────────────────────────────
  hydrate: () => {
    if (get().stateHydrated) {
      return Promise.resolve();
    }
    if (activeHydration) {
      return activeHydration;
    }

    activeHydration = (async () => {
      if (connectionRecovery.canConnect(LOCAL_HOST_ID))
        hostCatalog.lifecycle.resume(LOCAL_HOST_ID);
      const homeSignal = hostCatalog.connectionSignal(LOCAL_HOST_ID);
      const {
        homeCatalog,
        state: loaded,
        workspaceLoaded,
      } = await loadPersistedIdeState(homeSignal);
      // The home host's baseline is its catalog as loaded, taken before the
      // workspace is restored: a default chat restoring adds is new to the
      // host, and must be sent to it.
      const currentCatalog = homeSignal.aborted ? null : homeCatalog;
      if (currentCatalog)
        hostCatalog.baselines.adopt(
          LOCAL_HOST_ID,
          loaded,
          currentCatalog.chats,
        );
      const restored = workspace.restore(
        {
          activeProjectId: loaded.activeProjectId,
          chats: loaded.chats,
          closedProjects: loaded.closedProjects,
          messagesByChatId: loaded.messagesByChatId,
          projects: loaded.projects,
        },
        loaded.settings,
      );

      set({
        ...restored,
        // Models the loaded settings no longer offer move on load.
        ...settleSettings(restored, loaded.settings),
        ...plainPersistedFieldsOf(loaded),
        savedPrompts: loaded.savedPrompts,
        activeBrowserTabIdByProject: loaded.activeBrowserTabIdByProject,
        browserTabsByProject: loaded.browserTabsByProject,
        ...replaceHostActivity(get(), LOCAL_HOST_ID, currentCatalog ?? {}),
        homeCatalog: { loaded: false, error: null },
        stateHydrated: true,
        persistenceBlocked: !workspaceLoaded,
      });
      transcriptCache.markHydrated(restored.messagesByChatId);
      stopPeers?.();
      stopPeers = followWorkspacePeers(
        saveScheduler.flush,
        () => saveScheduler.pending().size > 0,
        (peer) => {
          const current = get();
          const patch = mergePeerWorkspace(
            current,
            peer,
            (id) =>
              fileEditorSessions.dirty(id).length > 0 ||
              Boolean(current.projectTerminalSessionIds[id]?.length),
          );
          if (!patch) return;
          set(patch);
          return encodeIdeWorkspace(get(), true);
        },
      );
      // A cached workspace can be shown while the home Host recovers.
      if (currentCatalog && !homeSignal.aborted) {
        try {
          hostCatalog.acceptHomeCatalog(currentCatalog, homeSignal);
        } catch (error) {
          connectionSupervisor.set(
            LOCAL_HOST_ID,
            "incompatible",
            error instanceof Error ? error.message : String(error),
          );
        }
      } else if (connectionSupervisor.get(LOCAL_HOST_ID).status === "ready") {
        // The ready event may have arrived before workspace recovery was eligible.
        void connectionRecovery.replace(LOCAL_HOST_ID);
      }

      void hostConnections.resumeHosts(
        getLoadedWorkspace()
          .workspaceProjects.filter(
            (entry) =>
              entry.status === "open" && entry.hostId !== LOCAL_HOST_ID,
          )
          .map((entry) => entry.hostId),
      );
    })().finally(() => {
      activeHydration = null;
    });

    return activeHydration;
  },

  ...transcriptCache.actions,
  ...hostCatalog.actions,
  ...hostConnections.actions,
}));

chatQueues.observe(useIdeStore.getState());
useIdeStore.subscribe(chatQueues.observe);
useIdeStore.subscribe(transcriptCache.observe);
export const bindWorkspaceRecovery = (reattach: (hostId: string) => void) =>
  followConnections(useIdeStore, hostCatalog.lifecycle, {
    reattach,
    isConnecting: hostConnections.isConnecting,
    refuse: hostConnections.refuse,
  });

// A chat keeps its attachments when its panel closes.
useIdeStore.subscribe((state, previous) => {
  if (state.chats !== previous.chats) {
    chatDrafts.discardAttachmentsForRemovedChats(state.chats);
  }
});

// The Files sessions follow the store: a files refresh revalidates clean
// files. Clean tabs belong to the folder where they were opened.
useIdeStore.subscribe((state, previous) => {
  if (state.projectFilesRefreshKeys !== previous.projectFilesRefreshKeys) {
    for (const [projectId, key] of Object.entries(
      state.projectFilesRefreshKeys,
    )) {
      if (previous.projectFilesRefreshKeys[projectId] !== key) {
        fileEditorSessions.refresh(projectId);
      }
    }
  }
  if (state.projects !== previous.projects) {
    const paths = new Map(
      state.projects.map((project) => [project.id, project.path]),
    );
    for (const project of previous.projects) {
      if (!paths.has(project.id)) {
        fileEditorSessions.drop(project.id);
      } else if (paths.get(project.id) !== project.path) {
        if (fileEditorSessions.dirty(project.id).length)
          fileEditorSessions.refresh(project.id);
        else fileEditorSessions.drop(project.id);
      }
    }
  }
});

const saveSlices = (dirty: ReadonlySet<SaveSlice>) => {
  const state = useIdeStore.getState();
  if (!state.stateHydrated) return;
  const { projects, chats, closedProjects, persistenceBlocked } = state;
  const catalogChanged = dirty.has("projects") || dirty.has("chats");
  const encoded = encodeIdeWorkspace(state, catalogChanged);
  savePersistedWorkspace(encoded, {
    hostIds: hostCatalog.baselines.hostIds(),
    rows: catalogChanged,
  });
  // A window that could not read the workspace sends its hosts nothing.
  if (catalogChanged && !persistenceBlocked) {
    hostCatalog.baselines.push(encoded, { chats, closedProjects, projects });
  }
};

const saveScheduler = createSaveScheduler({
  save: saveSlices,
  timers: browserSaveTimers(),
});
useIdeStore.subscribe(saveScheduler.observe);

// Edits made during an IPC write may still be in the debounce timer.
export async function flushWorkspaceForClose() {
  do {
    saveScheduler.flush();
    if (!(await workspacePersistence.flushForClose())) return false;
  } while (saveScheduler.pending().size);
  return true;
}
if (typeof window !== "undefined") {
  // Reload tears the document down without waiting for a scheduled save.
  window.addEventListener("beforeunload", saveScheduler.flush);
  window.addEventListener("pagehide", saveScheduler.flush);
}

// Which host a request is for (host-routing.ts): the host of the project the
// request names, by id, by one of its chats or terminals, or by path.
const TERMINAL_SESSION_PROJECT = /^__(?:project|browser)_terminal__:([^:]+)/;
setHomeConnectionForgetHandler((hostId) => hostCatalog.forget(hostId));

setHostResolver((hint) => {
  const state = useIdeStore.getState();
  const projects = [...state.projects, ...state.closedProjects];
  const hostOf = (projectId: unknown) => {
    const project =
      typeof projectId === "string"
        ? projects.find((item) => item.id === projectId)
        : undefined;
    return project ? getProjectHostId(project) : null;
  };

  const byProject = hostOf(hint.projectId);
  if (byProject) return byProject;
  if (typeof hint.chatId === "string") {
    const chat = state.chats.find((item) => item.id === hint.chatId);
    const byChat = hostOf(chat?.projectId);
    if (byChat) return byChat;
  }
  if (typeof hint.sessionId === "string") {
    const bySession = hostOf(
      TERMINAL_SESSION_PROJECT.exec(hint.sessionId)?.[1],
    );
    if (bySession) return bySession;
  }
  // A path alone is a guess; only callers with nothing but a path rely on
  // it. A caller that knows its Project names its Host (`projectScope`).
  if (typeof hint.projectPath === "string") {
    const match = findProjectForPath(
      projects,
      state.activeProjectId,
      hint.projectPath,
    );
    if (match) return getProjectHostId(match);
  }
  return LOCAL_HOST_ID;
});

// Settings follow the home host's own when it keeps them, from when its
// catalog is accepted (store/catalog-actions.ts).
configureHomeHostSettings(useIdeStore);
