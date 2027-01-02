import assert from "node:assert/strict";
import type { UIMessage } from "ai";
import { test, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import {
  createFakeApiClient,
  type FakeApiHandlers,
  fakeApiError,
} from "@/lib/api-client-fake";
import {
  createChatConfig,
  createProjectConfig,
  DEFAULT_SETTINGS,
} from "@/lib/ide-defaults";
import type { ProjectConfig } from "@/types/ide";
import { chatTurnOutcomes } from "../chat-turn-outcome";
import { shownStandaloneChatProject } from "../project-kind";
import { createCatalogActions } from "./catalog-actions";
import { createChatActions } from "./chat-actions";
import { createChatNavigation } from "./chat-navigation";
import { createHostReach } from "./host-reach";
import type { IdeState } from "./ide-store-types";
import {
  startNavigationHistoryTracking,
  useNavigationHistoryStore,
} from "./navigation-history-store";
import { createProjectLifecycleActions } from "./project-lifecycle-actions";
import { createStandaloneChatActions } from "./standalone-chat-actions";

const CHATS_ROOT = "/home/me/.dream/chats";

const createTestStore = (
  handlers: FakeApiHandlers = {},
  reach?: () => Promise<boolean>,
) => {
  const api = createFakeApiClient({
    createChatFolder: ({ projectId }) => ({
      path: `${CHATS_ROOT}/2026-11-16-${projectId.slice(0, 8)}`,
    }),
    ...handlers,
  });
  const plain = createProjectConfig("/workspace/app", DEFAULT_SETTINGS);
  const stopped: string[] = [];
  let persisted = 0;
  const persist = () => {
    persisted += 1;
  };
  const terminals = {
    dropProject: async (projectId: string) => {
      stopped.push(projectId);
    },
  };

  const store = createStore<IdeState>(
    () =>
      ({
        activeBrowserTabIdByProject: {},
        activeProjectId: null,
        activeTerminalSessionIdByProject: {},
        awaitingAnswerChatIds: {},
        browserStatusByTab: {},
        browserTabsByProject: {},
        chats: [],
        chatSort: "recent",
        closedProjects: [],
        draftChatIdByProject: {},
        gitWriteByProject: {},
        hostAwaitingApprovalChatIds: {},
        hostRunningChatIds: {},
        hosts: {},
        homeCatalog: { loaded: true, error: null },
        messagesByChatId: {},
        nextTerminalOrdinalByProject: {},
        sendingChatIds: {},
        projectFileSearchRequests: {},
        projectFilesRefreshKeys: {},
        projectGitPanelTabByProject: {},
        projectGitRefreshKeys: {},
        projects: [],
        projectTerminalSessionIds: {},
        settings: DEFAULT_SETTINGS,
        streamingChatIds: {},
        terminalSessionNames: {},
        terminalShell: {},
        terminalStatus: {},
        terminalTransport: {},
        titleGeneratingChatIds: {},
        transcriptPageByChatId: {},
      }) as unknown as IdeState,
  );
  const hosts = createHostReach(store.getState, {
    home: () => ({ status: "ready", error: null }),
  });
  store.setState({
    ...createChatNavigation(store, reach ? { reach } : hosts, terminals),
    ...createProjectLifecycleActions(store.setState, store.getState, {
      hosts,
      persist,
      terminals,
    }),
    ...createChatActions(store.setState, store.getState, {
      api: api.client,
      persist,
      terminals,
    }),
    ...createStandaloneChatActions(store.setState, store.getState, {
      reach: hosts,
      api: api.client,
      terminals,
    }),
  });
  store.getState().addProject(plain.path);

  return {
    calls: api.calls,
    persisted: () => persisted,
    store,
    stopped,
  };
};

const created = async (store: ReturnType<typeof createTestStore>["store"]) => {
  const result = await store.getState().createStandaloneChat();
  assert.ok(result.ok, "created");
  return result;
};

const giveMessage = (
  store: ReturnType<typeof createTestStore>["store"],
  chatId: string,
) =>
  store
    .getState()
    .setMessagesForChat(chatId, [
      { id: "m1", parts: [{ text: "hi", type: "text" }], role: "user" },
    ] as UIMessage[]);

test("creates a chat folder for a new Project id and shows it as a standalone project", async () => {
  const { calls, store } = createTestStore();

  const result = await created(store);

  const state = store.getState();
  const project = state.projects.find((item) => item.id === result.projectId);
  assert.ok(project?.standalone);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    name: "createChatFolder",
    request: { projectId: result.projectId },
  });
  assert.equal(
    project.path,
    `${CHATS_ROOT}/2026-11-16-${result.projectId.slice(0, 8)}`,
  );
  assert.equal(state.activeProjectId, result.projectId);
  assert.equal(project.ui.activeChatId, result.chatId);
});

test("a second New chat shows the empty one again without another folder", async () => {
  const { calls, store } = createTestStore();

  const first = await created(store);
  const second = await created(store);

  assert.equal(second.projectId, first.projectId);
  assert.equal(calls.length, 1);
});

test("a new chat after one with messages closes it, stopping its terminals", async () => {
  const { store, stopped } = createTestStore();

  const first = await created(store);
  giveMessage(store, first.chatId as string);
  const second = await created(store);

  const state = store.getState();
  assert.notEqual(second.projectId, first.projectId);
  assert.deepEqual(stopped, [first.projectId]);
  assert.deepEqual(
    state.projects.filter((item) => item.standalone).map((item) => item.id),
    [second.projectId],
  );
  assert.ok(state.closedProjects.some((item) => item.id === first.projectId));

  // Showing the first chat again swaps them back.
  assert.equal(
    await store.getState().revealChat(first.chatId as string, "standalone"),
    true,
  );
  const shown = store.getState();
  assert.equal(shown.activeProjectId, first.projectId);
  assert.deepEqual(stopped, [first.projectId, second.projectId]);
  assert.equal(
    shown.projects.find((item) => item.id === first.projectId)?.ui.activeChatId,
    first.chatId,
  );
});

test("a refused folder adds nothing and returns the host's error", async () => {
  const { store } = createTestStore({
    createChatFolder: () => {
      throw fakeApiError("createChatFolder", 409, "Inside a Git repository.");
    },
  });

  const result = await store.getState().createStandaloneChat();

  assert.equal(result.ok, false);
  assert.equal(store.getState().projects.length, 1);
});

test("deleting a standalone chat closes its project; purging it removes the project", async () => {
  const { persisted, store, stopped } = createTestStore();

  const { chatId, projectId } = await created(store);
  giveMessage(store, chatId as string);
  store.getState().deleteChat(chatId as string);

  let state = store.getState();
  assert.equal(
    state.projects.some((item) => item.id === projectId),
    false,
  );
  assert.ok(state.closedProjects.some((item) => item.id === projectId));
  assert.deepEqual(stopped, [projectId]);
  assert.equal(
    state.chats.filter((chat) => chat.projectId === projectId).length,
    1,
  );

  store.getState().permanentlyDeleteChats([chatId as string]);

  state = store.getState();
  assert.equal(
    [...state.projects, ...state.closedProjects].some(
      (item) => item.id === projectId,
    ),
    false,
  );
  assert.equal(persisted(), 1);
});

test("switching chats leaves a busy one open and closes an idle one", async () => {
  const { store, stopped } = createTestStore();

  const first = await created(store);
  giveMessage(store, first.chatId as string);
  const second = await created(store);
  giveMessage(store, second.chatId as string);
  // The second gets a terminal before the switch: it stays open, unshown.
  store.setState({
    projectTerminalSessionIds: { [second.projectId]: ["terminal-1"] },
  });
  const third = await created(store);

  let state = store.getState();
  const openIds = () =>
    store
      .getState()
      .projects.filter((project) => project.standalone)
      .map((project) => project.id);
  assert.deepEqual(openIds(), [second.projectId, third.projectId]);
  assert.deepEqual(stopped, [first.projectId]);
  assert.equal(state.activeProjectId, third.projectId);
  assert.equal(
    shownStandaloneChatProject(state.projects, state.activeProjectId)?.id,
    third.projectId,
  );

  // On another tab, the Chats tab stands for the one used last.
  state.setActiveProjectId(
    state.projects.find((project) => !project.standalone)?.id ?? null,
  );
  state = store.getState();
  assert.equal(
    shownStandaloneChatProject(state.projects, state.activeProjectId)?.id,
    third.projectId,
  );

  // Its shell exited: idle again, the second closes on the next switch.
  store.setState({ terminalStatus: { "terminal-1": "stopped" } });
  giveMessage(store, third.chatId as string);
  await created(store);
  assert.equal(openIds().includes(second.projectId), false);
});

test("purging skips a chat whose turn still runs on the host", async () => {
  const { store } = createTestStore();

  const { chatId, projectId } = await created(store);
  giveMessage(store, chatId as string);
  store.getState().deleteChat(chatId as string);
  store.setState({ hostRunningChatIds: { [chatId as string]: true } });

  store.getState().permanentlyDeleteChats([chatId as string]);

  const state = store.getState();
  assert.ok(state.closedProjects.some((item) => item.id === projectId));
  assert.ok(state.chats.some((chat) => chat.id === chatId));
});

test("showing a chat that is not standalone does nothing", async () => {
  const { store } = createTestStore();
  const plainChat = store.getState().chats[0];

  assert.equal(
    await store.getState().revealChat(plainChat?.id as string, "standalone"),
    false,
  );
});

test("a newer pending selection wins even when both reach the same Host", async () => {
  const earlier = Promise.withResolvers<boolean>();
  const later = Promise.withResolvers<boolean>();
  const waits = [earlier, later];
  const { store } = createTestStore(
    {},
    () => waits.shift()?.promise ?? Promise.resolve(false),
  );
  const a = await created(store);
  giveMessage(store, a.chatId as string);
  const b = await created(store);
  giveMessage(store, b.chatId as string);
  await created(store);
  store.setState({ stateHydrated: true });
  const previous = useNavigationHistoryStore.getState().history;
  const unread = chatTurnOutcomes.store.getState().unread;
  const stop = startNavigationHistoryTracking(store);
  try {
    const id = a.chatId as string;
    chatTurnOutcomes.store.setState({ unread: { [id]: true } });
    const first = store.getState().revealChat(id, "standalone");
    const second = store
      .getState()
      .revealChat(b.chatId as string, "standalone");
    later.resolve(true);
    assert.equal(await second, true);
    const after = useNavigationHistoryStore.getState().history;
    earlier.resolve(true);
    assert.equal(await first, false);
    assert.equal(store.getState().activeProjectId, b.projectId);
    assert.equal(chatTurnOutcomes.store.getState().unread[id], true);
    assert.equal(useNavigationHistoryStore.getState().history, after);
  } finally {
    stop();
    useNavigationHistoryStore.setState({ history: previous });
    chatTurnOutcomes.store.setState({ unread });
  }
});

test("reselecting the visible Chat retires a pending visit without waiting", async () => {
  const ready = Promise.withResolvers<boolean>();
  const { store } = createTestStore({}, () => ready.promise);
  const a = await created(store);
  giveMessage(store, a.chatId as string);
  const b = await created(store);
  const pending = store.getState().revealChat(a.chatId as string, "standalone");
  assert.equal(
    await store.getState().revealChat(b.chatId as string, "standalone"),
    true,
  );
  assert.equal(await pending, false);
  ready.resolve(true);
  assert.equal(store.getState().activeProjectId, b.projectId);
});

test.each([
  "standalone",
  "search",
] as const)("archiving during Host reach retires a %s visit before the Host answers", async (intent) => {
  const ready = Promise.withResolvers<boolean>();
  const { store } = createTestStore({}, () => ready.promise);
  const target = await created(store);
  const id = target.chatId as string;
  giveMessage(store, id);
  const current = await created(store);
  const opening = store.getState().revealChat(id, intent);
  store.getState().deleteChat(id);
  assert.equal(await opening, false);
  ready.resolve(true);
  assert.equal(await store.getState().revealChat(id, "standalone"), false);
  assert.equal(store.getState().activeProjectId, current.projectId);
  assert.ok(store.getState().chats.find((chat) => chat.id === id)?.deletedAt);
  assert.equal(await store.getState().revealChat(id, "search"), true);
  assert.equal(store.getState().activeProjectId, target.projectId);
});

test("opening one of a bot's chats leaves its others unread", async () => {
  const { store } = createTestStore();
  const bot: ProjectConfig = {
    ...createProjectConfig("/bots/reporter", DEFAULT_SETTINGS),
    standalone: { createdAt: "2026-01-01T00:00:00Z", kind: "dream.bot" },
  };
  const chats = ["Monday", "Tuesday"].map((title) => ({
    ...createChatConfig(bot, { title }),
    messageCount: 2,
  }));
  store.setState((state) => ({
    activeProjectId: null,
    chats: [...state.chats, ...chats],
    closedProjects: [bot],
  }));
  const seen = vi.spyOn(chatTurnOutcomes, "seen");
  try {
    assert.equal(await store.getState().revealChat(chats[1].id, "open"), true);
    assert.equal(store.getState().activeProjectId, bot.id);
    assert.deepEqual(seen.mock.calls, [[[chats[1].id]]]);
  } finally {
    seen.mockRestore();
  }
});

test("an invalid notification cannot supersede a valid sidebar visit", async () => {
  const ready = Promise.withResolvers<boolean>();
  const { store } = createTestStore({}, () => ready.promise);
  const target = await created(store);
  const id = target.chatId as string;
  giveMessage(store, id);
  await created(store);
  const pending = store.getState().revealChat(id, "standalone");
  assert.equal(await store.getState().revealChat(id, "open"), false);
  ready.resolve(true);
  assert.equal(await pending, true);
  assert.equal(store.getState().activeProjectId, target.projectId);
});

test("direct navigation cancels an outstanding visit even when focus stays put", async () => {
  const ready = Promise.withResolvers<boolean>();
  const { store } = createTestStore({}, () => ready.promise);
  const target = await created(store);
  const id = target.chatId as string;
  giveMessage(store, id);
  const visible = await created(store);
  const state = store.getState();
  const first = state.revealChat(id, "standalone");
  state.setActiveChatId(visible.projectId, visible.chatId);
  assert.equal(await first, false);
  const second = state.revealChat(id, "standalone");
  state.setActiveProjectId(visible.projectId);
  assert.equal(await second, false);
  state.showCodeView();
  const third = state.revealChat(id, "standalone");
  state.showCodeView();
  assert.equal(await third, false);
  ready.resolve(true);
  assert.notEqual(store.getState().activeProjectId, target.projectId);
});

test("a catalog purge during Host reach leaves the current selection intact", async () => {
  const ready = Promise.withResolvers<boolean>();
  const { store } = createTestStore({}, () => ready.promise);
  const target = await created(store);
  giveMessage(store, target.chatId as string);
  const current = await created(store);
  store.setState({ stateHydrated: true });
  const opening = store
    .getState()
    .revealChat(target.chatId as string, "standalone");
  const catalog = createCatalogActions(store.setState, store.getState, {
    persist: () => {},
    terminals: { dropProject: async () => {} },
  });
  catalog.applyCatalogChanges({ removedProjectIds: [target.projectId] });
  const afterPurge = store.getState();
  ready.resolve(true);
  assert.equal(await opening, false);
  assert.equal(store.getState(), afterPurge);
  assert.equal(afterPurge.activeProjectId, current.projectId);
});

test("search restores a closed Project's deleted Chat in one navigation visit", async () => {
  const { store } = createTestStore();
  const firstProject = store.getState().projects[0];
  const targetId = store
    .getState()
    .addChat(firstProject.id, undefined, { forceNew: true });
  assert.ok(targetId);
  giveMessage(store, targetId);
  store.getState().deleteChat(targetId);
  store.getState().addProject("/workspace/second");
  store.getState().closeProject(firstProject.id);
  store.setState({ stateHydrated: true });
  const originalHistory = useNavigationHistoryStore.getState().history;
  const stop = startNavigationHistoryTracking(store);
  try {
    assert.equal(await store.getState().revealChat(targetId, "open"), false);
    const visits = useNavigationHistoryStore.getState().history.entries.length;
    assert.equal(await store.getState().revealChat(targetId, "search"), true);
    assert.deepEqual(
      useNavigationHistoryStore.getState().history.entries.slice(visits),
      [{ projectId: firstProject.id, chatId: targetId }],
    );
    assert.equal(
      store.getState().chats.find((chat) => chat.id === targetId)?.deletedAt,
      null,
    );
  } finally {
    stop();
    useNavigationHistoryStore.setState({ history: originalHistory });
  }
});

test("turning a standalone chat into a project moves its folder and shows it there", async () => {
  const { calls, store } = createTestStore({
    convertChatFolder: ({ destination }) => ({
      path: destination.replace("~", "/home/me"),
      project: { name: "release-notes" },
    }),
  });
  const { chatId, projectId } = await created(store);
  giveMessage(store, chatId as string);

  assert.deepEqual(
    await store
      .getState()
      .convertStandaloneChat(chatId as string, "~/code/release-notes"),
    { ok: true },
  );

  const project = store
    .getState()
    .projects.find((item) => item.id === projectId);
  assert.equal(project?.standalone, null);
  assert.equal(project?.name, "release-notes");
  assert.equal(project?.path, "/home/me/code/release-notes");
  assert.equal(project?.ui.activeChatId, chatId);
  assert.equal(store.getState().activeProjectId, projectId);
  assert.deepEqual(calls.at(-1)?.request, {
    destination: "~/code/release-notes",
    projectId,
  });
  assert.deepEqual(
    await store.getState().convertStandaloneChat(chatId as string, "~/again"),
    { ok: false, reason: "not-standalone" },
  );
});

test("a chat that is working, or a Host that refuses, leaves the chat as it was", async () => {
  const { calls, store } = createTestStore({
    convertChatFolder: () => {
      throw fakeApiError("convertChatFolder", 409, "Already exists.");
    },
  });
  const { chatId, projectId } = await created(store);
  giveMessage(store, chatId as string);
  const before = () =>
    store.getState().projects.find((item) => item.id === projectId);
  const original = before();

  store.setState({
    hostRunningChatIds: { [chatId as string]: true },
  });
  assert.deepEqual(
    await store.getState().convertStandaloneChat(chatId as string, "~/x"),
    { ok: false, reason: "busy" },
  );
  assert.equal(
    calls.some((call) => call.name === "convertChatFolder"),
    false,
  );

  store.setState({ hostRunningChatIds: {} });
  const failed = await store
    .getState()
    .convertStandaloneChat(chatId as string, "~/x");
  assert.equal(failed.ok, false);
  assert.equal(failed.ok === false && failed.reason, "failed");
  assert.equal(before(), original);
});
