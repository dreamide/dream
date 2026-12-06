import assert from "node:assert/strict";
import type { UIMessage } from "ai";
import { test } from "vitest";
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
import { botCatalog } from "../bots/bot-catalog";
import { createChatActions } from "./chat-actions";
import type { IdeState } from "./ide-store-types";
import { createProjectLifecycleActions } from "./project-lifecycle-actions";
import { createWorktreeActions } from "./worktree-actions";

const createTestStore = (handlers: FakeApiHandlers = {}) => {
  const api = createFakeApiClient(handlers).client;
  const project = createProjectConfig("/workspace/source", DEFAULT_SETTINGS);
  const sourceChat = {
    ...createChatConfig(project, { title: "Source chat" }),
    remoteConversationId: "remote-session",
    remoteConversationModel: "remote-model",
    remoteConversationModelSpeed: "fast" as const,
    remoteConversationProjectPath: project.path,
  };
  project.ui = {
    ...project.ui,
    activeChatId: sourceChat.id,
    openChatIds: [sourceChat.id],
  };
  const messages = [
    {
      id: "message-one",
      parts: [{ text: "one", type: "text" }],
      role: "user",
    },
    {
      id: "message-two",
      parts: [{ text: "two", type: "text" }],
      role: "assistant",
    },
    {
      id: "message-three",
      parts: [{ text: "three", type: "text" }],
      role: "user",
    },
  ] as UIMessage[];
  const store = createStore<IdeState>(
    () =>
      ({
        activeProjectId: project.id,
        transcriptPageByChatId: {},
        chats: [sourceChat],
        chatSort: "recent",
        closedProjects: [],
        draftChatIdByProject: {},
        messagesByChatId: { [sourceChat.id]: messages },
        projects: [project],
        settings: DEFAULT_SETTINGS,
        hostRunningChatIds: {},
        streamingChatIds: {},
        titleGeneratingChatIds: {},
      }) as unknown as IdeState,
  );
  store.setState({
    ...createProjectLifecycleActions(store.setState, store.getState, {
      persist: () => {},
    }),
    ...createWorktreeActions(store.setState, store.getState, { api }),
    ...createChatActions(store.setState, store.getState, {
      api,
      persist: () => {},
    }),
  });

  return { messages, project, sourceChat, store };
};

test("branches a transcript prefix without mutating the source", () => {
  const { messages, project, sourceChat, store } = createTestStore();
  const sourceState = store.getState();
  const branchId = sourceState.branchChatInWorkspace({
    chatId: sourceChat.id,
    messageId: "message-two",
  });
  const state = store.getState();
  const branch = state.chats.find((chat) => chat.id === branchId);

  assert.equal(state.chats.length, 2);
  assert.equal(state.messagesByChatId[sourceChat.id], messages);
  assert.deepEqual(state.messagesByChatId[branchId], messages.slice(0, 2));
  assert.notEqual(state.messagesByChatId[branchId][0], messages[0]);
  assert.deepEqual(branch?.branchedFrom, {
    chatId: sourceChat.id,
    messageId: "message-two",
  });
  assert.equal(branch?.remoteConversationId, null);
  assert.equal(state.projects[0].ui.activeChatId, branchId);
  assert.deepEqual(state.projects[0].ui.openChatIds, [branchId]);
  assert.equal(state.activeProjectId, project.id);
});

test("branch failures and streaming leave chat state unchanged", () => {
  const { sourceChat, store } = createTestStore();
  const originalState = store.getState();

  assert.throws(() =>
    originalState.branchChatInWorkspace({
      chatId: sourceChat.id,
      messageId: "missing",
    }),
  );
  assert.equal(store.getState().chats, originalState.chats);

  store.setState({ streamingChatIds: { [sourceChat.id]: true } });
  assert.throws(
    () =>
      store.getState().branchChatInWorkspace({
        chatId: sourceChat.id,
        messageId: "message-one",
      }),
    /while it is streaming/,
  );
  // A turn on the host, which no session here follows, changes the
  // transcript just the same.
  store.setState({
    hostRunningChatIds: { [sourceChat.id]: "local" },
    streamingChatIds: {},
  });
  assert.throws(
    () =>
      store.getState().branchChatInWorkspace({
        chatId: sourceChat.id,
        messageId: "message-one",
      }),
    /while it is streaming/,
  );
  assert.equal(store.getState().chats, originalState.chats);
});

test("worktree creation adds exactly one seeded branch chat", async () => {
  const { project, sourceChat, store } = createTestStore({
    hubCreateWorktree: ({ projectId }) => ({
      project: {
        id: "host-source-branch",
        name: "source / source-branch",
        path: "/workspace/worktrees/source-branch",
        worktree: {
          baseRef: "main",
          branch: "source-branch",
          createdAt: "2026-01-01T00:00:00.000Z",
          kind: "worktree",
          mainWorktreePath: "/workspace/source",
          managed: true,
          parentProjectId: projectId,
          repoRoot: "/workspace/source",
        },
      },
      worktree: {
        baseRef: "main",
        branch: "source-branch",
        mainWorktreePath: "/workspace/source",
        path: "/workspace/worktrees/source-branch",
        repoRoot: "/workspace/source",
      },
    }),
  });

  {
    const result = await store.getState().createWorktreeProject(project.id, {
      baseRef: "main",
      branchName: "source-branch",
      initialChatSeed: {
        messageId: "message-two",
        messages: structuredClone(
          store.getState().messagesByChatId[sourceChat.id].slice(0, 2),
        ),
        sourceChat: structuredClone(sourceChat),
      },
    });
    const state = store.getState();
    const branch = state.chats.find((chat) => chat.id === result?.chatId);

    assert.equal(state.projects.length, 2);
    assert.equal(state.chats.length, 2);
    assert.equal(branch?.projectId, result?.projectId);
    assert.deepEqual(branch?.branchedFrom, {
      chatId: sourceChat.id,
      messageId: "message-two",
    });
    assert.equal(state.messagesByChatId[branch?.id ?? ""]?.length, 2);
    assert.equal(state.draftChatIdByProject[result?.projectId ?? ""], null);
  }
});

test("a failed worktree request leaves project and chat state unchanged", async () => {
  const { project, store } = createTestStore({
    hubCreateWorktree: () => {
      throw fakeApiError("hubCreateWorktree", 409, "branch exists");
    },
  });
  const originalState = store.getState();
  await assert.rejects(() =>
    store.getState().createWorktreeProject(project.id, {
      branchName: "existing-branch",
    }),
  );
  assert.equal(store.getState().projects, originalState.projects);
  assert.equal(store.getState().chats, originalState.chats);
  assert.equal(
    store.getState().messagesByChatId,
    originalState.messagesByChatId,
  );
});

test("auto-archive leaves a chat whose turn runs, here or on the host", () => {
  const project = createProjectConfig("/workspace/old", DEFAULT_SETTINGS);
  const longAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const old = (title: string) => ({
    ...createChatConfig(project, { title }),
    createdAt: longAgo,
    updatedAt: longAgo,
  });
  const idle = old("Idle");
  const streaming = old("Streaming here");
  const onHost = old("Running on the host");
  streaming.delegatedByChatId = idle.id;
  const store = createStore<IdeState>(
    () =>
      ({
        awaitingAnswerChatIds: {},
        chats: [idle, streaming, onHost],
        projects: [project],
        closedProjects: [],
        draftChatIdByProject: {},
        hostAwaitingApprovalChatIds: {},
        hostRunningChatIds: { [onHost.id]: "local" },
        sendingChatIds: {},
        settings: { ...DEFAULT_SETTINGS, archiveChatsAfterDays: 7 },
        streamingChatIds: { [streaming.id]: true },
        titleGeneratingChatIds: {},
      }) as unknown as IdeState,
  );
  const { archiveInactiveChats } = createChatActions(
    store.setState,
    store.getState,
    { persist: () => {} },
  );

  assert.equal(archiveInactiveChats(), 1);
  assert.deepEqual(
    store
      .getState()
      .chats.filter((chat) => chat.deletedAt)
      .map((chat) => chat.id),
    [idle.id],
  );
});

test("a Bot's home chat is never archived, by hand or when idle", () => {
  const project = createProjectConfig("/bots/ann", DEFAULT_SETTINGS);
  const longAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const home = {
    ...createChatConfig(project, { title: "Ann" }),
    createdAt: longAgo,
    updatedAt: longAgo,
  };
  botCatalog.replaceHost("local", [
    {
      avatar: {},
      createdAt: longAgo,
      homeChatId: home.id,
      id: "ann",
      mcpServers: [],
      model: "gpt-5",
      name: "Ann",
      permissionLimit: "auto-accept-edits",
      projectId: project.id,
      provider: "openai",
      reasoningEffort: null,
      updatedAt: longAgo,
    },
  ]);
  try {
    const store = createStore<IdeState>(
      () =>
        ({
          awaitingAnswerChatIds: {},
          chats: [home],
          closedProjects: [],
          draftChatIdByProject: {},
          hostAwaitingApprovalChatIds: {},
          hostRunningChatIds: {},
          projects: [project],
          sendingChatIds: {},
          settings: { ...DEFAULT_SETTINGS, archiveChatsAfterDays: 7 },
          streamingChatIds: {},
          titleGeneratingChatIds: {},
        }) as unknown as IdeState,
    );
    const { archiveInactiveChats, deleteChat } = createChatActions(
      store.setState,
      store.getState,
      { persist: () => {} },
    );

    assert.equal(archiveInactiveChats(), 0);
    deleteChat(home.id);
    assert.equal(store.getState().chats[0]?.deletedAt, null);
  } finally {
    botCatalog.forgetHost("local");
  }
});
