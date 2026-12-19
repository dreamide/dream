// An SSH host's catalog arriving after its projects showed from the
// workspace snapshot: the real projects replace the snapshot ones where the
// tabs are now.

import { projectToWorkspaceRow } from "@dream/desktop-shared/persisted-state-codec.js";
import { createChatConfig } from "@dream/protocol/catalog-entries.js";
import type { CatalogResponse } from "@dream/protocol/types/catalog.js";
import { expect, test, vi } from "vitest";
import { createStore, type StoreApi } from "zustand/vanilla";
import { createProjectConfig, DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type { PersistedWorkspaceProject, ProjectConfig } from "@/types/ide";
import { createCatalogActions } from "./catalog-actions";
import type { IdeState } from "./ide-store-types";
import {
  BROWSER_TAB_KEYED_STATE,
  CHAT_KEYED_STATE,
  PROJECT_KEYED_PERSISTED_STATE,
  PROJECT_KEYED_RUNTIME_STATE,
  TERMINAL_SESSION_KEYED_STATE,
} from "./project-runtime-state";

/** Every map the store registers per project, chat, terminal or tab. */
const registeredMaps = Object.fromEntries(
  [
    ...BROWSER_TAB_KEYED_STATE,
    ...CHAT_KEYED_STATE,
    ...PROJECT_KEYED_PERSISTED_STATE,
    ...PROJECT_KEYED_RUNTIME_STATE,
    ...TERMINAL_SESSION_KEYED_STATE,
  ].map((key) => [key, {}]),
);

const hostState = {
  catalog: { chats: [], projects: [] } as {
    chats: unknown[];
    projects: unknown[];
    runningChatIds?: string[];
    awaitingApprovalChatIds?: string[];
  },
  reads: 0,
  workspaceProjects: [] as PersistedWorkspaceProject[],
};

/** The store's host catalogs over `store`, its action in the store. */
const createTestCatalog = (
  store: StoreApi<IdeState>,
  persist: () => void = () => {},
) => {
  hostState.reads = 0;
  const catalog = createCatalogActions(store.setState, store.getState, {
    getPlatform: () => ({
      homeLabel: "This computer",
      homeRoute: { id: "local", kind: "local" },
    }),
    loadCatalog: async () => {
      hostState.reads += 1;
      return { runningChatIds: [], ...hostState.catalog } as CatalogResponse;
    },
    persist,
    persistence: {
      applyPeerRowsForNewProjects: () => false,
      getLoadedWorkspace: () => ({
        workspaceProjects: hostState.workspaceProjects,
      }),
    },
    terminals: { dropProject: async () => {} },
  });
  store.setState(catalog.actions);
  return catalog;
};

const onDevbox = (path: string, name: string): ProjectConfig => ({
  ...createProjectConfig(path, DEFAULT_SETTINGS),
  hostId: "devbox",
  name,
});

test("a host's catalog replaces its snapshot projects in place", async () => {
  const localA = createProjectConfig("/local/a", DEFAULT_SETTINGS);
  const remote = onDevbox("/srv/app", "App (snapshot)");
  const remoteClosed = onDevbox("/srv/old", "Old (snapshot)");
  const localB = createProjectConfig("/local/b", DEFAULT_SETTINGS);
  const remoteChat = {
    ...createChatConfig(remote, { title: "Remote chat" }),
    messageCount: 3,
  };

  // Saved by a window that had devbox: the remote project open between
  // the two local ones, its chat open.
  hostState.workspaceProjects = [
    projectToWorkspaceRow(
      {
        ...remote,
        ui: { ...remote.ui, activeChatId: remoteChat.id },
      },
      "open",
      1,
    ),
    projectToWorkspaceRow(remoteClosed, "open", 3),
  ] as PersistedWorkspaceProject[];
  hostState.catalog = {
    chats: [remoteChat],
    projects: [
      { ...remote, hostId: undefined, name: "App" },
      { ...remoteClosed, hostId: undefined, name: "Old" },
    ],
  };

  // Meanwhile, from the snapshot: the old one was closed while away.
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeProjectId: remote.id,
        chats: [],
        closedProjects: [remoteClosed],
        draftChatIdByProject: {},
        hostAwaitingApprovalChatIds: {},
        hostRunningChatIds: {},
        messagesByChatId: {},
        projects: [localA, remote, localB],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
        streamingChatIds: {},
      }) as unknown as IdeState,
  );
  const catalog = createTestCatalog(store);

  await catalog.loadHostCatalog("devbox");

  const state = store.getState();
  expect(state.projects.map((project) => project.name)).toEqual([
    localA.name,
    "App",
    localB.name,
  ]);
  expect(state.projects[1]?.hostId).toBe("devbox");
  expect(state.projects[1]?.ui.activeChatId).toBe(remoteChat.id);
  expect(state.closedProjects.map((project) => project.name)).toEqual(["Old"]);
  expect(
    state.chats
      .filter((chat) => chat.projectId === remote.id)
      .map((chat) => chat.id),
  ).toEqual([remoteChat.id]);
  expect(state.activeProjectId).toBe(remote.id);
});

test("a project the host refused (it has one at that path) becomes the host's project, in place, with its chats", async () => {
  const localA = createProjectConfig("/local/a", DEFAULT_SETTINGS);
  const refused = onDevbox("/srv/app", "App (new)");
  const kept = onDevbox("/srv/app", "App");
  const refusedChat = {
    ...createChatConfig(refused, { title: "Started here" }),
    messageCount: 2,
  };
  hostState.workspaceProjects = [];
  hostState.catalog = {
    chats: [],
    projects: [{ ...kept, hostId: undefined }],
  };

  let saves = 0;
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeProjectId: refused.id,
        chats: [refusedChat],
        closedProjects: [],
        draftChatIdByProject: {},
        hostAwaitingApprovalChatIds: {},
        hostRunningChatIds: {},
        messagesByChatId: {},
        projects: [localA, refused],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
        streamingChatIds: {},
      }) as unknown as IdeState,
  );
  const catalog = createTestCatalog(store, () => {
    saves += 1;
  });

  await catalog.adoptHostProjects("devbox", [
    { existingId: kept.id, id: refused.id },
  ]);

  const state = store.getState();
  expect(state.projects.map((project) => project.id)).toEqual([
    localA.id,
    kept.id,
  ]);
  expect(state.projects[1]?.hostId).toBe("devbox");
  expect(state.closedProjects.map((project) => project.id)).not.toContain(
    kept.id,
  );
  expect(state.activeProjectId).toBe(kept.id);
  expect(
    state.chats.find((chat) => chat.id === refusedChat.id)?.projectId,
  ).toBe(kept.id);
  expect(saves).toBe(1);
  // Adopting conflicts reconciles the catalog in one read, never two.
  expect(hostState.reads).toBe(1);
});

test("a Host snapshot replaces just its own activity, even when the Chat rows are gone", async () => {
  const remote = onDevbox("/srv/app", "App");
  const remoteChat = createChatConfig(remote, {});
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeProjectId: remote.id,
        chats: [remoteChat],
        closedProjects: [],
        projects: [remote],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
        hostRunningChatIds: {},
        hostAwaitingApprovalChatIds: {},
      }) as unknown as IdeState,
  );
  const catalog = createTestCatalog(store);
  hostState.workspaceProjects = [];
  for (const id of [remoteChat.id, "before-row"]) {
    catalog.setHostTurnRunning("devbox", id, true);
    catalog.setHostChatAwaitingApproval("devbox", id, true);
  }
  hostState.catalog = {
    projects: [],
    chats: [],
    runningChatIds: ["other"],
    awaitingApprovalChatIds: ["other"],
  };
  await catalog.loadHostCatalog("second");
  expect(store.getState().hostRunningChatIds).toEqual({
    [remoteChat.id]: "devbox",
    "before-row": "devbox",
    other: "second",
  });
  hostState.catalog = { projects: [], chats: [] };
  await catalog.loadHostCatalog("devbox");
  expect(store.getState().chats.some((chat) => chat.id === remoteChat.id)).toBe(
    false,
  );
  expect(store.getState().hostRunningChatIds).toEqual({ other: "second" });
  expect(store.getState().hostAwaitingApprovalChatIds).toEqual({
    other: "second",
  });
  catalog.setHostTurnRunning("devbox", "other", false);
  expect(store.getState().hostRunningChatIds).toEqual({ other: "second" });
  expect(store.getState().hostAwaitingApprovalChatIds).toEqual({
    other: "second",
  });
});

test("the local host's reload never removes an SSH host's project", async () => {
  const local = createProjectConfig("/local/a", DEFAULT_SETTINGS);
  const remote = onDevbox("/srv/app", "App");
  const remoteChat = {
    ...createChatConfig(remote, { title: "Remote chat" }),
    messageCount: 1,
  };
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeProjectId: remote.id,
        chats: [remoteChat],
        closedProjects: [],
        draftChatIdByProject: {},
        hostAwaitingApprovalChatIds: {},
        hostRunningChatIds: {},
        messagesByChatId: {},
        projects: [local, remote],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
        streamingChatIds: {},
      }) as unknown as IdeState,
  );
  const catalog = createTestCatalog(store);

  // The local host says these are gone: they were never its own.
  catalog.applyCatalogChanges({
    removedChatIds: [remoteChat.id],
    removedProjectIds: [remote.id],
  });

  const state = store.getState();
  expect(state.projects.map((project) => project.id)).toEqual([
    local.id,
    remote.id,
  ]);
  expect(state.chats.map((chat) => chat.id)).toContain(remoteChat.id);
  expect(state.activeProjectId).toBe(remote.id);

  // Its own host can remove it.
  catalog.applyCatalogChanges({ removedProjectIds: [remote.id] }, "devbox");
  expect(store.getState().projects.map((project) => project.id)).not.toContain(
    remote.id,
  );
});

test("forget clears baselines, suspended state, and pending loads for a host", async () => {
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeProjectId: null,
        chats: [],
        closedProjects: [],
        hostConnections: [],
        hosts: { devbox: { error: null, loaded: false, state: "connected" } },
        messagesByChatId: {},
        projects: [],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
      }) as unknown as IdeState,
  );
  const catalog = createTestCatalog(store);
  hostState.catalog = { chats: [], projects: [] };
  await catalog.lifecycle.refresh("devbox");
  expect(catalog.lifecycle.hasBaseline("devbox")).toBe(true);

  catalog.lifecycle.suspend("devbox");
  catalog.forget("devbox");
  expect(catalog.lifecycle.hasBaseline("devbox")).toBe(false);
  // Refreshing again after forget succeeds because suspended state was cleared.
  await catalog.lifecycle.refresh("devbox");
  expect(catalog.lifecycle.hasBaseline("devbox")).toBe(true);
});

test("reloadCatalog updates unloaded chat messageCount and refreshes cached transcripts", async () => {
  const remote = onDevbox("/srv/app", "App");
  const loadedChat = {
    ...createChatConfig(remote, { title: "Loaded" }),
    messageCount: 1,
  };
  const unloadedChat = {
    ...createChatConfig(remote, { title: "Unloaded" }),
    messageCount: 1,
  };
  const applyCatalogTranscript = vi.fn(async () => {});
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeProjectId: remote.id,
        applyCatalogTranscript,
        chats: [loadedChat, unloadedChat],
        closedProjects: [],
        hostConnections: [],
        hosts: { devbox: { error: null, loaded: true, state: "connected" } },
        messagesByChatId: { [loadedChat.id]: [] },
        projects: [remote],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
      }) as unknown as IdeState,
  );
  const catalog = createTestCatalog(store);
  catalog.baselines.adopt("devbox", store.getState(), [
    loadedChat,
    unloadedChat,
  ]);
  hostState.catalog = {
    chats: [
      { ...loadedChat, messageCount: 5 },
      { ...unloadedChat, messageCount: 4 },
    ],
    projects: [{ ...remote, hostId: undefined }],
  };

  await catalog.reloadCatalog("devbox");

  expect(applyCatalogTranscript).toHaveBeenCalledExactlyOnceWith(loadedChat.id);
  expect(
    store.getState().chats.find((c) => c.id === unloadedChat.id)?.messageCount,
  ).toBe(4);
});
