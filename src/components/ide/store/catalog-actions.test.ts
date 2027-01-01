import { createChatConfig } from "@dream/protocol/catalog-entries.js";
import type { CatalogResponse } from "@dream/protocol/types/catalog.js";
import { expect, test, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { createProjectConfig, DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { createCatalogActions } from "./catalog-actions";
import type { IdeState } from "./ide-store-types";
import {
  BROWSER_TAB_KEYED_STATE,
  CHAT_KEYED_STATE,
  PROJECT_KEYED_PERSISTED_STATE,
  PROJECT_KEYED_RUNTIME_STATE,
  TERMINAL_SESSION_KEYED_STATE,
} from "./project-runtime-state";
import { testHost } from "./test-host-descriptor";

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

const project = (path: string): ProjectConfig => ({
  ...createProjectConfig(path, DEFAULT_SETTINGS),
  ui: {
    ...createProjectConfig(path, DEFAULT_SETTINGS).ui,
    chatHistoryPanelOpen: true,
  },
});

const chat = (owner: ProjectConfig, title: string): ChatConfig =>
  ({ ...createChatConfig(owner, { title }), messageCount: 1 }) as ChatConfig;

const createTestStore = () => {
  const open = project("/work/open");
  const closed = project("/work/closed");
  const openChat = chat(open, "Open chat");
  const closedChat = chat(closed, "Closed chat");
  const stoppedSessions: string[] = [];
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeProjectId: open.id,
        chats: [openChat, closedChat],
        closedProjects: [closed],
        draftChatIdByProject: {},
        messagesByChatId: { [openChat.id]: [] },
        projects: [{ ...open, ui: { ...open.ui, activeChatId: openChat.id } }],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
        streamingChatIds: {},
      }) as unknown as IdeState,
  );
  const catalog = createCatalogActions(store.setState, store.getState, {
    persist: () => {},
    terminals: {
      dropProject: vi.fn(async (projectId: string) => {
        stoppedSessions.push(
          ...(store.getState().projectTerminalSessionIds[projectId] ?? []),
        );
      }),
    },
  });
  store.setState(catalog.actions);
  return {
    catalog,
    closed,
    closedChat,
    open,
    openChat,
    stoppedSessions,
    store,
  };
};

test("catalog fields change; this window's workspace fields stay", () => {
  const { catalog, open, store } = createTestStore();

  catalog.applyCatalogChanges({
    projects: [
      {
        ...open,
        runCommand: "pnpm start",
        ui: { chatHistoryPanelOpen: false },
      },
    ],
  });

  const updated = store.getState().projects[0];
  expect(updated?.runCommand).toBe("pnpm start");
  expect(updated?.ui.chatHistoryPanelOpen).toBe(true);
});

test("a project another window added arrives closed", () => {
  const { catalog, store } = createTestStore();
  const added = project("/work/added");

  catalog.applyCatalogChanges({ projects: [added] });

  expect(store.getState().projects.map((item) => item.id)).not.toContain(
    added.id,
  );
  expect(store.getState().closedProjects.map((item) => item.id)).toContain(
    added.id,
  );
});

test("chats are upserted and removed, with their transcripts", () => {
  const { catalog, open, openChat, closedChat, store } = createTestStore();
  const newChat = chat(open, "From elsewhere");

  catalog.applyCatalogChanges({
    chats: [{ ...closedChat, title: "Renamed" }, newChat],
    removedChatIds: [openChat.id],
  });

  const { chats, messagesByChatId } = store.getState();
  expect(chats.find((item) => item.id === closedChat.id)?.title).toBe(
    "Renamed",
  );
  expect(chats.some((item) => item.id === newChat.id)).toBe(true);
  expect(chats.some((item) => item.id === openChat.id)).toBe(false);
  expect(Object.hasOwn(messagesByChatId, openChat.id)).toBe(false);
});

test("a removed project takes its chats with it", () => {
  const { catalog, closed, closedChat, store } = createTestStore();

  catalog.applyCatalogChanges({ removedProjectIds: [closed.id] });

  expect(store.getState().closedProjects).toEqual([]);
  expect(store.getState().chats.some((item) => item.id === closedChat.id)).toBe(
    false,
  );
});

test("catalog deletion of the last standalone chat closes its project and stops its terminals once", () => {
  const { catalog, open, openChat, stoppedSessions, store } = createTestStore();
  store.setState({
    projects: store.getState().projects.map((project) => ({
      ...project,
      standalone: { createdAt: new Date().toISOString(), kind: "chat" },
    })),
    projectTerminalSessionIds: { [open.id]: ["shell"] },
    terminalStatus: { shell: "running" },
  });
  const deletion = {
    chats: [{ ...openChat, deletedAt: new Date().toISOString() }],
  };
  catalog.applyCatalogChanges(deletion);
  catalog.applyCatalogChanges(deletion);
  expect(stoppedSessions).toEqual(["shell"]);
  const state = store.getState();
  expect(state.terminalStatus).toEqual({});
  expect(state.projectTerminalSessionIds).toEqual({});
  expect(state.closedProjects.some((p) => p.id === open.id)).toBe(true);
  expect(state.chats.find((c) => c.id === openChat.id)?.deletedAt).toBe(
    deletion.chats[0].deletedAt,
  );
});

test("a project its host removed has its terminals stopped and leaves no runtime state behind", () => {
  const { catalog, open, stoppedSessions, store } = createTestStore();
  store.setState({
    projectGitRefreshKeys: { [open.id]: 3 },
    projectTerminalSessionIds: { [open.id]: ["session-1"] },
    terminalStatus: { "session-1": "running" },
  } as Partial<IdeState>);

  catalog.applyCatalogChanges({ removedProjectIds: [open.id] });

  // Stopped while its session ids were still in the store.
  expect(stoppedSessions).toEqual(["session-1"]);
  const state = store.getState();
  expect(state.projects).toEqual([]);
  expect(state.projectGitRefreshKeys).toEqual({});
  expect(state.projectTerminalSessionIds).toEqual({});
  expect(state.terminalStatus).toEqual({});
});

test("reloadCatalog awaits active open chat transcripts without blocking on background chats", async () => {
  const open = project("/work/open");
  const background = project("/work/background");
  const activeChat = chat(open, "Active");
  const backgroundChat = chat(background, "Background");
  let resolveActive!: () => void;
  const activeGate = new Promise<void>((resolve) => {
    resolveActive = resolve;
  });
  const applyCatalogTranscript = vi.fn((chatId: string) =>
    chatId === activeChat.id ? activeGate : new Promise<void>(() => {}),
  );
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeProjectId: open.id,
        applyCatalogTranscript,
        chats: [activeChat, backgroundChat],
        closedProjects: [],
        draftChatIdByProject: {},
        messagesByChatId: { [activeChat.id]: [], [backgroundChat.id]: [] },
        projects: [
          {
            ...open,
            ui: {
              ...open.ui,
              activeChatId: activeChat.id,
              openChatIds: [activeChat.id],
            },
          },
          {
            ...background,
            ui: {
              ...background.ui,
              activeChatId: backgroundChat.id,
              openChatIds: [backgroundChat.id],
            },
          },
        ],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
        streamingChatIds: {},
      }) as unknown as IdeState,
  );
  const catalog = createCatalogActions(store.setState, store.getState, {
    loadCatalog: async () =>
      ({
        chats: [activeChat, backgroundChat],
        host: testHost,
        projects: [open, background],
        runningChatIds: [],
      }) as unknown as CatalogResponse,
    persist: () => {},
    terminals: { dropProject: async () => {} },
  });

  let reloaded = false;
  const reloading = catalog.reloadCatalog().then(() => {
    reloaded = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(applyCatalogTranscript).toHaveBeenCalledWith(activeChat.id);
  expect(applyCatalogTranscript).toHaveBeenCalledWith(backgroundChat.id);
  expect(reloaded).toBe(false);

  resolveActive();
  await reloading;
  expect(reloaded).toBe(true);
});
