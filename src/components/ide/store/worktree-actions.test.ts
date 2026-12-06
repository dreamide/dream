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
import type {
  BrowserTabState,
  ProjectGitWorktreeInfo,
  ProjectWorktreeInfo,
} from "@/types/ide";
import { normalizeProjectPathKey } from "../ide-state";
import { createCatalogActions } from "./catalog-actions";
import type { IdeState } from "./ide-store-types";
import { createProjectLifecycleActions } from "./project-lifecycle-actions";
import {
  BROWSER_TAB_KEYED_STATE,
  CHAT_KEYED_STATE,
  PROJECT_KEYED_PERSISTED_STATE,
  PROJECT_KEYED_RUNTIME_STATE,
  TERMINAL_SESSION_KEYED_STATE,
} from "./project-runtime-state";
import { createRuntimeActions } from "./runtime-actions";
import { createWorktreeActions } from "./worktree-actions";

const WORKTREE_PATH = "/workspace/worktrees/source-feature";

/** A worktree record as its Host keeps it. */
const worktreeRecord = (
  fields: Pick<
    ProjectWorktreeInfo,
    "branch" | "mainWorktreePath" | "parentProjectId"
  > &
    Partial<ProjectWorktreeInfo>,
): ProjectWorktreeInfo => ({
  baseRef: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  kind: "worktree",
  managed: true,
  repoRoot: fields.mainWorktreePath,
  ...fields,
});

const createTestStore = (handlers: FakeApiHandlers = {}) => {
  const api = createFakeApiClient(handlers);
  const persist = vi.fn();
  const parent = createProjectConfig("/workspace/source", DEFAULT_SETTINGS);
  const worktree = createProjectConfig(WORKTREE_PATH, DEFAULT_SETTINGS);
  worktree.worktree = worktreeRecord({
    baseRef: "main",
    branch: "feature",
    mainWorktreePath: parent.path,
    parentProjectId: parent.id,
  });
  const staleClosedWorktree = createProjectConfig(
    `${WORKTREE_PATH}/`,
    DEFAULT_SETTINGS,
  );
  const worktreeChat = createChatConfig(worktree, { title: "Worktree chat" });
  const parentChat = createChatConfig(parent, { title: "Parent chat" });
  const messages = [
    { id: "message-one", parts: [{ text: "one", type: "text" }], role: "user" },
  ] as UIMessage[];

  const store = createStore<IdeState>(
    () =>
      ({
        activeProjectId: worktree.id,
        chats: [worktreeChat, parentChat],
        chatSort: "recent",
        closedProjects: [staleClosedWorktree],
        draftChatIdByProject: {},
        messagesByChatId: {
          [parentChat.id]: messages,
          [worktreeChat.id]: messages,
        },
        activeBrowserTabIdByProject: {},
        activeTerminalSessionIdByProject: {},
        awaitingAnswerChatIds: {},
        browserStatusByTab: {},
        browserTabsByProject: {},
        nextTerminalOrdinalByProject: {},
        sendingChatIds: {},
        projectFilesRefreshKeys: {},
        projectGitRefreshKeys: {},
        projectTerminalSessionIds: {},
        terminalSessionNames: {},
        terminalShell: {},
        terminalStatus: {},
        terminalTransport: {},
        projects: [parent, worktree],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
        streamingChatIds: {},
        titleGeneratingChatIds: {},
      }) as unknown as IdeState,
  );
  const catalog = createCatalogActions(store.setState, store.getState, {
    persist: () => {},
  });
  store.setState({
    ...createProjectLifecycleActions(store.setState, store.getState, {
      persist,
    }),
    ...createWorktreeActions(store.setState, store.getState, {
      api: api.client,
      catalog,
    }),
    ...createRuntimeActions(store.setState),
  });

  return {
    calls: api.calls,
    parent,
    parentChat,
    persist,
    store,
    worktree,
    worktreeChat,
  };
};

const hasProjectPath = (state: IdeState, projectPath: string) =>
  [...state.projects, ...state.closedProjects].some(
    (project) =>
      normalizeProjectPathKey(project.path) ===
      normalizeProjectPathKey(projectPath),
  );

const cleanupResponse = {
  branch: "feature",
  branchDeleted: true,
  branchDeleteError: null,
  path: WORKTREE_PATH,
  pruned: false,
  removed: true,
} as const;

test("forgetWorktree sends the recorded branch and stops the worktree's terminals", async () => {
  const { calls, parent, store, worktree } = createTestStore({
    gitWorktreeCleanup: () => cleanupResponse,
  });

  const result = await store.getState().forgetWorktree({
    deleteBranch: true,
    mainWorktreePath: parent.path,
    worktreePath: worktree.path,
  });

  assert.equal(result.branchDeleted, true);
  assert.deepEqual(calls, [
    {
      name: "gitWorktreeCleanup",
      request: {
        branch: "feature",
        confirmedBranchHead: null,
        deleteBranch: true,
        force: false,
        projectPath: parent.path,
        worktreePath: worktree.path,
      },
    },
  ]);
  // The app's own record is left for purgeWorktreeProject.
  assert.equal(hasProjectPath(store.getState(), WORKTREE_PATH), true);
  // The main checkout's worktrees and branches changed.
  assert.equal(store.getState().projectGitRefreshKeys[parent.id], 1);
});

test("purgeWorktreeProject drops the worktree, its chats, and activates the parent", async () => {
  const { parent, parentChat, store, worktree, worktreeChat } = createTestStore(
    { gitWorktreeCleanup: () => cleanupResponse },
  );

  await store.getState().forgetWorktree({
    mainWorktreePath: parent.path,
    worktreePath: worktree.path,
  });
  assert.equal(store.getState().projectGitRefreshKeys[parent.id], 1);
  store.getState().purgeWorktreeProject(worktree.path);

  const state = store.getState();
  assert.equal(hasProjectPath(state, WORKTREE_PATH), false);
  assert.deepEqual(
    state.projects.map((project) => project.id),
    [parent.id],
  );
  assert.deepEqual(
    state.chats.map((chat) => chat.id),
    [parentChat.id],
  );
  assert.equal(state.messagesByChatId[worktreeChat.id], undefined);
  assert.ok(state.messagesByChatId[parentChat.id]);
  // The parent is the default activation target, and its status is stale.
  // Purging refreshes it too, for a worktree removed some other way (with
  // its branch); a project read in the background is read once, when shown.
  assert.equal(state.activeProjectId, parent.id);
  assert.equal(state.projectGitRefreshKeys[parent.id], 2);
});

test("forgetWorktree answers as gone when git no longer knows the worktree", async () => {
  const { parent, store, worktree } = createTestStore({
    gitWorktreeCleanup: () => {
      throw fakeApiError(
        "gitWorktreeCleanup",
        404,
        "Worktree was not found for this repository.",
      );
    },
  });

  const result = await store.getState().forgetWorktree({
    mainWorktreePath: parent.path,
    worktreePath: worktree.path,
  });

  assert.deepEqual(result, {
    branch: "feature",
    branchDeleted: false,
    branchDeleteError: null,
    path: worktree.path,
    pruned: true,
    removed: true,
  });
});

test("forgetWorktree rethrows other failures without touching state", async () => {
  const { parent, store, worktree } = createTestStore({
    gitWorktreeCleanup: () => {
      throw fakeApiError(
        "gitWorktreeCleanup",
        400,
        "fatal: 'feature' contains modified or untracked files, use --force to delete it",
      );
    },
  });
  const originalState = store.getState();

  await assert.rejects(
    store.getState().forgetWorktree({
      mainWorktreePath: parent.path,
      worktreePath: worktree.path,
    }),
    /modified or untracked files/,
  );

  const state = store.getState();
  assert.equal(state.projects, originalState.projects);
  assert.equal(state.chats, originalState.chats);
  assert.equal(state.closedProjects, originalState.closedProjects);
  assert.equal(state.activeProjectId, worktree.id);
  // A removal can fail partway: the main checkout is read again anyway.
  assert.equal(state.projectGitRefreshKeys[parent.id], 1);
});

test("purgeWorktreeProject falls back when the activation target is missing", () => {
  const { parent, store, worktree } = createTestStore();

  store.getState().purgeWorktreeProject(worktree.path, {
    activateProjectId: "missing-project",
  });

  const state = store.getState();
  assert.equal(hasProjectPath(state, WORKTREE_PATH), false);
  assert.equal(state.activeProjectId, parent.id);
  assert.equal(state.projectGitRefreshKeys[parent.id], undefined);
});

test("purging a worktree leaves no state keyed by it, its sessions, tabs or chats", () => {
  const { store, worktree, worktreeChat } = createTestStore();
  const sessionId = `__project_terminal__:${worktree.id}:1`;
  const tab = { id: "tab-1" } as BrowserTabState;
  store.setState({
    activeBrowserTabIdByProject: { [worktree.id]: tab.id },
    activeTerminalSessionIdByProject: { [worktree.id]: sessionId },
    awaitingAnswerChatIds: { [worktreeChat.id]: true },
    browserStatusByTab: { [tab.id]: { loading: true, error: null } },
    browserTabsByProject: { [worktree.id]: [tab] },
    draftChatIdByProject: { [worktree.id]: null },
    nextTerminalOrdinalByProject: { [worktree.id]: 2 },
    projectFilesRefreshKeys: { [worktree.id]: 1 },
    projectGitPanelTabByProject: { [worktree.id]: "log" },
    projectGitRefreshKeys: { [worktree.id]: 1 },
    projectTerminalSessionIds: { [worktree.id]: [sessionId] },
    sendingChatIds: { [worktreeChat.id]: true },
    streamingChatIds: { [worktreeChat.id]: true },
    terminalSessionNames: { [sessionId]: "shell" },
    terminalShell: { [sessionId]: "bash" },
    terminalStatus: { [sessionId]: "running" },
    terminalTransport: { [sessionId]: "pty" },
    titleGeneratingChatIds: { [worktreeChat.id]: true },
  });

  store.getState().purgeWorktreeProject(worktree.path);

  const state = store.getState();
  const keysLeft = (maps: readonly (keyof IdeState)[], key: string) =>
    maps.filter((map) => key in (state[map] as Record<string, unknown>));
  assert.deepEqual(keysLeft(PROJECT_KEYED_RUNTIME_STATE, worktree.id), []);
  assert.deepEqual(keysLeft(PROJECT_KEYED_PERSISTED_STATE, worktree.id), []);
  assert.deepEqual(keysLeft(TERMINAL_SESSION_KEYED_STATE, sessionId), []);
  assert.deepEqual(keysLeft(BROWSER_TAB_KEYED_STATE, tab.id), []);
  assert.deepEqual(keysLeft(CHAT_KEYED_STATE, worktreeChat.id), []);
});

test("closing a project drops its runtime state but keeps its browser tabs", () => {
  const { store, worktree } = createTestStore();
  const sessionId = `__project_terminal__:${worktree.id}:1`;
  const tab = { id: "tab-1" } as BrowserTabState;
  store.setState({
    activeBrowserTabIdByProject: { [worktree.id]: tab.id },
    browserStatusByTab: { [tab.id]: { loading: true, error: null } },
    browserTabsByProject: { [worktree.id]: [tab] },
    projectGitRefreshKeys: { [worktree.id]: 3 },
    projectTerminalSessionIds: { [worktree.id]: [sessionId] },
    terminalStatus: { [sessionId]: "running" },
  });

  store.getState().closeProject(worktree.id);

  const state = store.getState();
  assert.equal(state.projectGitRefreshKeys[worktree.id], undefined);
  assert.equal(state.projectTerminalSessionIds[worktree.id], undefined);
  assert.equal(state.terminalStatus[sessionId], undefined);
  assert.equal(state.browserStatusByTab[tab.id], undefined);
  assert.deepEqual(state.browserTabsByProject[worktree.id], [tab]);
  assert.equal(state.activeBrowserTabIdByProject[worktree.id], tab.id);
  assert.equal(
    state.closedProjects.some((project) => project.id === worktree.id),
    true,
  );
});

test("completeWorktreeProject merges against the recorded base and refreshes the parent", async () => {
  const { calls, parent, store, worktree } = createTestStore({
    gitWorktreeMerge: () => ({
      baseBranch: "main",
      branch: "feature",
      fastForward: true,
      mainWorktreePath: parent.path,
      mergeCommit: "abc123",
      previousMainBranch: "main",
      status: "merged" as const,
    }),
  });

  const result = await store.getState().completeWorktreeProject(worktree.id, {
    acknowledgeUncommitted: true,
  });

  assert.equal(result.status, "merged");
  assert.deepEqual(calls, [
    {
      name: "gitWorktreeMerge",
      request: {
        acknowledgeUncommitted: true,
        baseRef: "main",
        projectPath: worktree.path,
      },
    },
  ]);
  assert.equal(store.getState().projectGitRefreshKeys[parent.id], 1);
});

test("completeWorktreeProject leaves the parent alone on a conflict", async () => {
  const { parent, store, worktree } = createTestStore({
    gitWorktreeMerge: () => ({
      baseBranch: "main",
      branch: "feature",
      conflictingFiles: ["README.md"],
      mainWorktreePath: parent.path,
      previousMainBranch: "main",
      status: "conflict" as const,
    }),
  });

  const result = await store
    .getState()
    .completeWorktreeProject(worktree.id, {});

  assert.equal(result.status, "conflict");
  assert.equal(store.getState().projectGitRefreshKeys[parent.id], undefined);
});

/** The Hub API's worktree Operation, answering as the Host would. */
const hubWorktrees =
  (paths: Record<string, string>): FakeApiHandlers["hubCreateWorktree"] =>
  ({ baseRef, branchName, projectId }) => {
    const worktreePath = paths[branchName] ?? `/workspace/${branchName}`;
    const worktree = {
      baseRef: baseRef || "main",
      branch: branchName,
      mainWorktreePath: "/workspace/source",
      path: worktreePath,
      repoRoot: "/workspace/source",
    };
    return {
      project: {
        id: `host-${branchName}`,
        name: `source / ${branchName}`,
        path: worktreePath,
        worktree: worktreeRecord({
          baseRef: worktree.baseRef,
          branch: branchName,
          mainWorktreePath: worktree.mainWorktreePath,
          parentProjectId: projectId,
        }),
      },
      worktree,
    };
  };

test("createWorktreeProject opens the Project its Host made, on its changes", async () => {
  const worktreePath = "/workspace/foreground-worktree";
  const { calls, parent, store } = createTestStore({
    hubCreateWorktree: hubWorktrees({ feature: worktreePath }),
  });

  const created = await store
    .getState()
    .createWorktreeProject(parent.id, { branchName: "feature" });

  assert.deepEqual(
    calls.find((call) => call.name === "hubCreateWorktree")?.request,
    { baseRef: null, branchName: "feature", projectId: parent.id },
  );
  const state = store.getState();
  assert.equal(created?.projectId, "host-feature");
  assert.equal(state.activeProjectId, "host-feature");
  const opened = state.projects.find(
    (project) => project.id === "host-feature",
  );
  assert.equal(opened?.path, worktreePath);
  assert.equal(opened?.name, "source / feature");
  assert.equal(opened?.worktree?.branch, "feature");
  assert.equal(opened?.worktree?.parentProjectId, parent.id);
  assert.equal(opened?.ui.rightPanelView, "git");
});

test("createWorktreeProject can open the worktree without taking focus", async () => {
  const backgroundPath = "/workspace/background-worktree";
  const { parent, store } = createTestStore({
    hubCreateWorktree: hubWorktrees({ background: backgroundPath }),
  });
  store.setState({ activeProjectId: parent.id });

  const created = await store.getState().createWorktreeProject(parent.id, {
    activate: false,
    branchName: "background",
  });

  const state = store.getState();
  assert.ok(created?.projectId);
  assert.equal(hasProjectPath(state, backgroundPath), true);
  assert.equal(state.activeProjectId, parent.id);
  const opened = state.projects.find(
    (project) => project.id === created.projectId,
  );
  assert.equal(opened?.worktree?.branch, "background");
  assert.equal(opened?.worktree?.parentProjectId, parent.id);
  assert.equal(opened?.worktree?.managed, true);
  store.getState().setActiveProjectId(created.projectId);
  assert.equal(store.getState().activeProjectId, created.projectId);

  // The default still switches to the new worktree.
  const foreground = await store
    .getState()
    .createWorktreeProject(parent.id, { branchName: "feature-two" });
  assert.equal(store.getState().activeProjectId, foreground?.projectId);
});

test("createWorktreeProject passes on its Host's refusal", async () => {
  const { parent, store } = createTestStore({
    hubCreateWorktree: () => {
      throw fakeApiError("hubCreateWorktree", 409, "branch exists");
    },
  });

  await assert.rejects(
    store.getState().createWorktreeProject(parent.id, { branchName: "taken" }),
    /branch exists/,
  );
  assert.equal(store.getState().projects.length, 2);
});

const listedWorktree = (
  worktreePath: string,
  branch: string | null = "listed",
): ProjectGitWorktreeInfo => ({
  appManaged: true,
  bare: false,
  branch,
  commit: "abc123",
  detached: branch === null,
  locked: false,
  path: worktreePath,
  prunable: false,
});

test("attachWorktreeProject opens the Project its Host recorded for the folder", async () => {
  const { calls, parent, store } = createTestStore({
    hubCreateProject: ({ path }) => ({
      created: true,
      project: {
        id: "host-listed",
        name: "source-listed",
        path: path ?? "",
        worktree: worktreeRecord({
          branch: "listed",
          mainWorktreePath: parent.path,
          parentProjectId: parent.id,
        }),
      },
    }),
  });
  const listedPath = "/workspace/worktrees/source-listed";

  await store.getState().attachWorktreeProject(listedWorktree(listedPath), {
    mainWorktreePath: parent.path,
    repoRoot: parent.path,
  });

  assert.deepEqual(
    calls.find((call) => call.name === "hubCreateProject")?.request,
    { path: listedPath },
  );
  const opened = store
    .getState()
    .projects.find((project) => project.path === listedPath);
  assert.equal(opened?.id, "host-listed");
  assert.equal(opened?.worktree?.branch, "listed");
  assert.equal(opened?.worktree?.parentProjectId, parent.id);
  assert.equal(store.getState().activeProjectId, opened?.id);
});

test("attachWorktreeProject takes the Host's record for a Project already open", async () => {
  const listedPath = "/workspace/worktrees/source-listed";
  const harness: { id?: string } = {};
  const { parent, store } = createTestStore({
    hubCreateProject: ({ path }) => ({
      created: false,
      project: {
        id: harness.id ?? "",
        name: "source-listed",
        path: path ?? "",
        worktree: worktreeRecord({
          branch: "listed",
          mainWorktreePath: parent.path,
          parentProjectId: parent.id,
        }),
      },
    }),
  });
  store.getState().addProject(listedPath);
  const open = store
    .getState()
    .projects.find((project) => project.path === listedPath);
  assert.equal(open?.worktree, null);
  harness.id = open?.id;

  await store.getState().attachWorktreeProject(listedWorktree(listedPath), {
    mainWorktreePath: parent.path,
    repoRoot: parent.path,
  });

  const projects = store
    .getState()
    .projects.filter((project) => project.path === listedPath);
  assert.equal(projects.length, 1);
  assert.equal(projects[0]?.worktree?.branch, "listed");
});

test("attachWorktreeProject opens a worktree listed on an SSH host on that host", async () => {
  const { calls, parent, store } = createTestStore({
    hubCreateProject: ({ path }) => ({
      created: true,
      project: {
        id: "devbox-listed",
        name: "source-listed",
        path: path ?? "",
        // The Host's own Project at the main checkout, if any: not the
        // local one at the same path, which is another machine's folder.
        worktree: worktreeRecord({
          branch: "listed",
          mainWorktreePath: parent.path,
          parentProjectId: null,
        }),
      },
    }),
  });
  const listedPath = "/workspace/worktrees/source-listed";

  await store.getState().attachWorktreeProject(listedWorktree(listedPath), {
    hostId: "devbox",
    mainWorktreePath: parent.path,
    repoRoot: parent.path,
  });

  assert.equal(
    calls.filter((call) => call.name === "hubCreateProject").length,
    1,
  );
  const opened = store
    .getState()
    .projects.find((project) => project.path === listedPath);
  assert.equal(opened?.id, "devbox-listed");
  assert.equal(opened?.hostId, "devbox");
  assert.equal(opened?.worktree?.parentProjectId, null);
});

test("attachWorktreeProject still opens the folder when its Host cannot record it", async () => {
  const { parent, store } = createTestStore({
    hubCreateProject: () => {
      throw fakeApiError("hubCreateProject", 500, "catalog unavailable");
    },
  });
  const listedPath = "/workspace/worktrees/source-listed";
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

  await store.getState().attachWorktreeProject(listedWorktree(listedPath), {
    mainWorktreePath: parent.path,
    repoRoot: parent.path,
  });

  warn.mockRestore();
  assert.equal(hasProjectPath(store.getState(), listedPath), true);
});

test("forgetClosedProject removes a closed project for good, with its chats", () => {
  const { parent, parentChat, persist, store, worktree } = createTestStore();

  // An open project is not removed this way.
  store.getState().forgetClosedProject(parent.id);
  assert.ok(store.getState().projects.some((p) => p.id === parent.id));
  assert.equal(persist.mock.calls.length, 0);

  store.getState().closeProject(parent.id);
  store.getState().forgetClosedProject(parent.id);

  const state = store.getState();
  assert.ok(
    ![...state.projects, ...state.closedProjects].some(
      (p) => p.id === parent.id,
    ),
  );
  assert.ok(!state.chats.some((chat) => chat.id === parentChat.id));
  assert.equal(state.messagesByChatId[parentChat.id], undefined);
  assert.ok(state.projects.some((p) => p.id === worktree.id));
  assert.equal(persist.mock.calls.length, 1);
});
