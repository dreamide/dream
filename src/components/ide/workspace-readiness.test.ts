import { createChatConfig } from "@dream/protocol/catalog-entries.js";
import { describe, expect, test, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { createConnectionSupervisor } from "@/lib/connections/supervisor";
import { createProjectConfig, DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import type { IdeState } from "./store/ide-store-types";
import { afterPaint, waitForWorkspaceReady } from "./workspace-readiness";

const makeProject = (
  path: string,
  standalone?: ProjectConfig["standalone"],
): ProjectConfig => ({
  ...createProjectConfig(path, DEFAULT_SETTINGS),
  ...(standalone ? { standalone } : {}),
});

const makeChat = (project: ProjectConfig, title: string): ChatConfig =>
  createChatConfig(project, { title }) as ChatConfig;

const deferred = <T = void>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

describe("waitForWorkspaceReady", () => {
  test("waits for catalog, unloaded visible transcripts, models, host settings, schedules, and active resources", async () => {
    const bot = makeProject("/bots/helper", {
      createdAt: "2026-01-01T00:00:00.000Z",
      kind: "dream.bot",
    });
    const activeChat = makeChat(bot, "Active");
    const splitChat = makeChat(bot, "Split");
    const hiddenChat = makeChat(bot, "Hidden");

    const transcriptGate = deferred();
    const modelsGate = deferred();
    const settingsGate = deferred();
    const schedulesGate = deferred();
    const resourcesGate = deferred();

    const loadRecentMessagesForChat = vi.fn(async () => {
      await transcriptGate.promise;
      return [];
    });
    const refreshProviderModels = vi.fn(async () => {
      await modelsGate.promise;
    });
    const waitForHostSettings = vi.fn(async () => {
      await settingsGate.promise;
    });
    const loadSchedules = vi.fn(async () => {
      await schedulesGate.promise;
    });
    const waitForResources = vi.fn(async () => {
      await resourcesGate.promise;
    });

    const store = createStore<IdeState>(
      () =>
        ({
          activeProjectId: bot.id,
          chats: [activeChat, splitChat, hiddenChat],
          closedProjects: [],
          homeCatalog: { error: null, loaded: false },
          loadRecentMessagesForChat,
          messagesByChatId: { [splitChat.id]: [] },
          projects: [
            {
              ...bot,
              ui: {
                ...bot.ui,
                activeChatId: activeChat.id,
                openChatIds: [activeChat.id, splitChat.id],
              },
            },
          ],
          refreshProviderModels,
        }) as unknown as IdeState,
    );
    const supervisor = createConnectionSupervisor();
    supervisor.set("connecting");

    let finished = false;
    const ready = waitForWorkspaceReady(
      { timeoutMs: 2_000 },
      {
        loadSchedules,
        store,
        supervisor,
        waitForHostSettings,
        waitForResources,
        yieldForEffects: () => Promise.resolve(),
      },
    ).then(() => {
      finished = true;
    });

    await Promise.resolve();
    expect(finished).toBe(false);
    expect(loadRecentMessagesForChat).not.toHaveBeenCalled();

    // Catalog arrives -> starts loading visible workspace data.
    supervisor.set("ready");
    store.setState({ homeCatalog: { error: null, loaded: true } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(loadRecentMessagesForChat).toHaveBeenCalledTimes(1);
    expect(loadRecentMessagesForChat).toHaveBeenCalledWith(activeChat.id);
    expect(refreshProviderModels).toHaveBeenCalledTimes(1);
    expect(waitForHostSettings).toHaveBeenCalledTimes(1);
    expect(loadSchedules).toHaveBeenCalledWith(bot.id);
    expect(waitForResources).toHaveBeenCalledWith({
      excludeKinds: ["pullRequestContext", "pullRequestRead"],
    });
    expect(finished).toBe(false);

    transcriptGate.resolve();
    modelsGate.resolve();
    settingsGate.resolve();
    schedulesGate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(finished).toBe(false);

    resourcesGate.resolve();
    await ready;
    expect(finished).toBe(true);
  });

  test("refreshes Host settings when refreshHostSettings is true (resume path)", async () => {
    const project = makeProject("/work/app");
    const refreshHostSettings = vi.fn(async () => {});
    const waitForHostSettings = vi.fn(async () => {});
    const loadSchedules = vi.fn(async () => {});
    const store = createStore<IdeState>(
      () =>
        ({
          activeProjectId: project.id,
          chats: [],
          closedProjects: [],
          homeCatalog: { error: null, loaded: true },
          loadRecentMessagesForChat: vi.fn(async () => []),
          messagesByChatId: {},
          projects: [project],
          refreshProviderModels: vi.fn(async () => {}),
        }) as unknown as IdeState,
    );
    const supervisor = createConnectionSupervisor();
    supervisor.set("ready");

    await waitForWorkspaceReady(
      { refreshHostSettings: true },
      {
        loadSchedules,
        refreshHostSettings,
        store,
        supervisor,
        waitForHostSettings,
        waitForResources: async () => {},
        yieldForEffects: () => Promise.resolve(),
      },
    );

    expect(refreshHostSettings).toHaveBeenCalledTimes(1);
    expect(waitForHostSettings).not.toHaveBeenCalled();
    expect(loadSchedules).not.toHaveBeenCalled();
  });

  test("reads every bot's schedules when the bots' results are shown", async () => {
    const standalone = {
      createdAt: "2026-01-01T00:00:00.000Z",
      kind: "dream.bot",
    } as const;
    const open = makeProject("/bots/open", standalone);
    const closed = makeProject("/bots/closed", standalone);
    const loadSchedules = vi.fn(async () => {});
    const store = createStore<IdeState>(
      () =>
        ({
          activeProjectId: null,
          appView: "bots",
          chats: [],
          closedProjects: [closed],
          homeCatalog: { error: null, loaded: true },
          loadRecentMessagesForChat: vi.fn(async () => []),
          messagesByChatId: {},
          projects: [makeProject("/work/app"), open],
          refreshProviderModels: vi.fn(async () => {}),
        }) as unknown as IdeState,
    );
    const supervisor = createConnectionSupervisor();
    supervisor.set("ready");

    await waitForWorkspaceReady(
      {},
      {
        loadSchedules,
        store,
        supervisor,
        waitForHostSettings: async () => {},
        waitForResources: async () => {},
        yieldForEffects: () => Promise.resolve(),
      },
    );

    expect(loadSchedules.mock.calls).toEqual([[open.id], [closed.id]]);
  });

  test("returns immediately when Host is offline instead of hanging", async () => {
    const refreshProviderModels = vi.fn(async () => {});
    const store = createStore<IdeState>(
      () =>
        ({
          activeProjectId: null,
          chats: [],
          closedProjects: [],
          homeCatalog: { error: null, loaded: false },
          loadRecentMessagesForChat: vi.fn(async () => []),
          messagesByChatId: {},
          projects: [],
          refreshProviderModels,
        }) as unknown as IdeState,
    );
    const supervisor = createConnectionSupervisor();
    supervisor.set("offline", "Unreachable");

    await waitForWorkspaceReady(
      { timeoutMs: 2_000 },
      {
        store,
        supervisor,
        waitForHostSettings: async () => {},
        waitForResources: async () => {},
        yieldForEffects: () => Promise.resolve(),
      },
    );

    expect(refreshProviderModels).not.toHaveBeenCalled();
  });

  test("bounds waiting with timeoutMs so a stuck read cannot block reveal", async () => {
    const project = makeProject("/work/app");
    const store = createStore<IdeState>(
      () =>
        ({
          activeProjectId: project.id,
          chats: [],
          closedProjects: [],
          homeCatalog: { error: null, loaded: true },
          loadRecentMessagesForChat: vi.fn(async () => []),
          messagesByChatId: {},
          projects: [project],
          refreshProviderModels: () => new Promise<void>(() => {}),
        }) as unknown as IdeState,
    );
    const supervisor = createConnectionSupervisor();
    supervisor.set("ready");

    await waitForWorkspaceReady(
      { timeoutMs: 25 },
      {
        store,
        supervisor,
        waitForHostSettings: async () => {},
        waitForResources: async () => {},
        yieldForEffects: () => Promise.resolve(),
      },
    );
  });

  test("afterPaint resolves cleanly", async () => {
    await afterPaint(20);
  });
});
