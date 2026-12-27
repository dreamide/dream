import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_PROJECT_UI,
  DEFAULT_SETTINGS,
  decodePersistedState,
  mergeWorkspaceAndCatalog,
} from "@dream/desktop-shared/persisted-state-codec.js";
import { CATALOG_READS, CATALOG_WRITE_SET } from "@dream/host/state";
import { acquireStateLock, runStateWrite } from "@dream/host/storage";
import { createChatConfig } from "@dream/protocol/catalog-entries.js";
import { test } from "vitest";
import {
  recordLoadedWorkspace,
  recordWorkspace,
  takeWorkspaceChanges,
} from "../src/components/ide/store/workspace-save.ts";
import {
  closeWorkspaceDatabase as closePersistedStateDatabase,
  createWorkspaceSaveQueue,
  importLegacyStateDatabase,
  installIdConfigValue,
  loadPersistedState,
  openWorkspaceDatabase,
  readOrCreatePersistedInstallId,
  workspaceWriteSet,
  writeWorkspace,
} from "./workspace-state.js";

// One database holding both owners' tables, as a desktop whose workspace
// could not move out has: the workspace's writes are its own, the catalog's
// the Host's.
const getPersistedStateDatabase = ({ databasePath }) =>
  openWorkspaceDatabase(databasePath);
const loadPersistedCatalog = (options) =>
  CATALOG_READS.catalog(getPersistedStateDatabase(options));
const loadPersistedChatMessages = (chatId, options) =>
  CATALOG_READS.transcript(getPersistedStateDatabase(options), { chatId });
const writeState = (name, payload, options) =>
  Object.hasOwn(workspaceWriteSet.writes, name)
    ? writeWorkspace(name, payload, options)
    : runStateWrite(
        getPersistedStateDatabase(options),
        CATALOG_WRITE_SET.writes[name],
        payload,
      );

/**
 * Saves `state` as the workspace the way the app does: the renderer's
 * change set (workspace-save.ts) from what is stored to `state`, applied by
 * the main process. Hosts in `state.describedHostIds` (the local host by
 * default) are described completely; others only have their rows moved.
 */
const savePersistedWorkspace = (state, options) => {
  const changes = takeWorkspaceChanges(
    recordLoadedWorkspace(loadPersistedState(options)),
    recordWorkspace(state, { rows: true }),
    new Set(state.describedHostIds ?? ["local"]),
  );
  return changes ? writeState("workspace-changes", changes, options) : true;
};

// One database, two owners: the workspace (saved as a change set) and the local
// host's catalog (applied as changes). These save a full state to both and
// load it back merged, the way the renderer does.
const saveWholeState = (state, options) => {
  savePersistedWorkspace(state, options);
  writeState(
    "catalog-changes",
    {
      chats: state.chats ?? [],
      projects: [...(state.projects ?? []), ...(state.closedProjects ?? [])],
    },
    options,
  );
  for (const [chatId, messages] of Object.entries(
    state.messagesByChatId ?? {},
  )) {
    writeState("transcript", { chatId, messages }, options);
  }
  return true;
};

const loadPersistedFullState = (options) =>
  decodePersistedState(
    mergeWorkspaceAndCatalog({
      catalog: loadPersistedCatalog(options),
      workspace: loadPersistedState(options),
    }),
  );

const createProject = (id, lastUsedAt) => ({
  browserUrl: "",
  id,
  icon: null,
  lastUsedAt,
  metadata: {},
  model: "",
  modelSpeed: "standard",
  name: id,
  path: path.join("C:\\projects", id),
  provider: "openai",
  reasoningEffort: null,
  runCommand: "pnpm dev",
  ui: {
    activeChatId: null,
    chatColumnWidths: {},
    chatHistoryPanelOpen: false,
    multiChat: false,
    openChatIds: [],
    panelSizes: {
      chatHistoryPanelWidth: 400,
      leftSidebarWidth: 240,
      rightPanelWidth: 520,
      terminalHeight: 260,
    },
    rightPanelOpen: true,
    rightPanelView: "git",
    stashItems: [],
  },
  worktree: null,
});

test("stash items survive a relational persistence round trip", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const timestamp = "2026-08-15T12:00:00.000Z";
  const project = createProject("project-one", timestamp);
  project.ui.rightPanelView = "stash";
  project.ui.stashItems = [
    {
      agentMode: "plan",
      createdAt: timestamp,
      id: "stash-one",
      model: "gpt-5",
      modelSpeed: "fast",
      permissionMode: "standard",
      provider: "openai",
      reasoningEffort: "high",
      references: [],
      text: "queued work",
      updatedAt: timestamp,
    },
  ];

  try {
    saveWholeState(
      {
        activeBrowserTabIdByProject: {},
        activeProjectId: project.id,
        browserTabsByProject: {},
        chats: [],
        chatSort: "recent",
        closedProjects: [],
        messagesByChatId: {},
        projects: [project],
        settings: {},
      },
      { databasePath },
    );

    const loaded = loadPersistedFullState({ databasePath });
    assert.equal(loaded.projects[0]?.ui.rightPanelView, "stash");
    // The retired Standard mode under Plan reads as "ask"; agentMode is gone.
    const { agentMode: _agentMode, ...stashItem } = project.ui.stashItems[0];
    assert.deepEqual(loaded.projects[0]?.ui.stashItems, [
      { ...stashItem, permissionMode: "ask" },
    ]);
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("chat branch lineage survives a relational persistence round trip", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const timestamp = "2026-08-05T12:00:00.000Z";
  const project = createProject("project-one", timestamp);
  project.ui.activeChatId = "branch-chat";
  project.ui.openChatIds = ["branch-chat"];

  try {
    saveWholeState(
      {
        activeBrowserTabIdByProject: {},
        activeProjectId: project.id,
        browserTabsByProject: {},
        chats: [
          {
            agentMode: "build",
            branchedFrom: {
              chatId: "deleted-parent",
              messageId: "parent-message",
            },
            createdAt: timestamp,
            deletedAt: null,
            id: "branch-chat",
            model: "gpt-5.6",
            modelSpeed: "standard",
            permissionMode: "full-access",
            projectId: project.id,
            provider: "openai",
            reasoningEffort: null,
            remoteConversationId: null,
            remoteConversationModel: null,
            remoteConversationModelSpeed: null,
            remoteConversationProjectPath: null,
            sparklesPalette: "default",
            title: "Branch",
            updatedAt: timestamp,
          },
        ],
        chatSort: "recent",
        closedProjects: [],
        messagesByChatId: {
          "branch-chat": [
            {
              id: "branch-message",
              parts: [{ text: "hello", type: "text" }],
              role: "user",
            },
          ],
        },
        projects: [project],
        settings: {},
      },
      { databasePath },
    );

    const loaded = loadPersistedFullState({ databasePath });
    assert.deepEqual(loaded.chats[0]?.branchedFrom, {
      chatId: "deleted-parent",
      messageId: "parent-message",
    });
    assert.equal(loaded.chats[0]?.messageCount, 1);
    assert.deepEqual(loaded.messagesByChatId, {});
    assert.deepEqual(
      loadPersistedChatMessages("branch-chat", { databasePath }),
      [
        {
          id: "branch-message",
          parts: [{ text: "hello", type: "text" }],
          role: "user",
        },
      ],
    );

    saveWholeState(
      {
        activeBrowserTabIdByProject: {},
        activeProjectId: project.id,
        browserTabsByProject: {},
        chats: loaded.chats,
        chatSort: "recent",
        closedProjects: [],
        messagesByChatId: {},
        projects: [project],
        settings: {},
      },
      { databasePath },
    );

    assert.equal(
      loadPersistedChatMessages("branch-chat", { databasePath }).length,
      1,
      "metadata-only saves preserve lazy message rows",
    );
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("MCP servers and project overrides survive a persistence round trip", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const server = {
    args: ["-y", "@modelcontextprotocol/server-github"],
    command: "npx",
    createdAt: "2026-07-19T12:00:00.000Z",
    enabled: true,
    env: { GITHUB_TOKEN: "token" },
    headers: {},
    id: "mcp-github",
    name: "github",
    transport: "stdio",
    url: "",
  };

  try {
    saveWholeState(
      {
        activeBrowserTabIdByProject: {},
        activeProjectId: "project-one",
        browserTabsByProject: {},
        chats: [],
        chatSort: "recent",
        closedProjects: [],
        messagesByChatId: {},
        projects: [
          {
            ...createProject("project-one", "2026-07-19T12:00:00.000Z"),
            mcpServerOverrides: { "mcp-github": false, junk: "no" },
          },
        ],
        settings: { mcpServers: [server, { id: "invalid" }] },
      },
      { databasePath },
    );

    const loaded = loadPersistedFullState({ databasePath });
    assert.deepEqual(loaded.settings.mcpServers, [server]);
    assert.equal(loaded.projects[0].mcpServerOverrides, undefined);
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

const createState = (project, overrides = {}) => ({
  activeBrowserTabIdByProject: {},
  activeProjectId: project.id,
  browserTabsByProject: {},
  chats: [],
  chatSort: "recent",
  closedProjects: [],
  messagesByChatId: {},
  projects: [project],
  settings: {},
  ...overrides,
});

const createStoredSavedPrompt = (id, timestamp, overrides = {}) => ({
  createdAt: timestamp,
  id,
  prompt: `Prompt for ${id}`,
  name: id,
  updatedAt: timestamp,
  ...overrides,
});

const createStoredChat = (id, projectId, timestamp, overrides = {}) => ({
  agentMode: "build",
  branchedFrom: null,
  createdAt: timestamp,
  deletedAt: null,
  id,
  model: "gpt-5.6",
  modelSpeed: "standard",
  permissionMode: "full-access",
  projectId,
  provider: "openai",
  reasoningEffort: null,
  remoteConversationId: null,
  remoteConversationModel: null,
  remoteConversationModelSpeed: null,
  remoteConversationProjectPath: null,
  sparklesPalette: "default",
  title: id,
  updatedAt: timestamp,
  ...overrides,
});

test("the retired Tasks workspace loads as Code", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const project = createProject("project-one", "2026-08-15T12:00:00.000Z");

  try {
    for (const appView of ["tasks", "pipeline", "not-a-view"]) {
      saveWholeState(createState(project, { appView }), { databasePath });
      assert.equal(loadPersistedFullState({ databasePath }).appView, "code");
    }
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("saved prompts survive a relational persistence round trip, app-wide and in order", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const timestamp = "2026-09-01T12:00:00.000Z";
  const project = createProject("project-one", timestamp);
  const savedPrompts = [
    createStoredSavedPrompt("prompt-two", timestamp, {
      prompt: "Address the review comments on {{branch}}",
      name: "Address review",
      updatedAt: "2026-09-02T12:00:00.000Z",
    }),
    createStoredSavedPrompt("prompt-one", timestamp),
  ];

  try {
    saveWholeState(createState(project, { savedPrompts }), {
      databasePath,
    });
    assert.deepEqual(
      loadPersistedFullState({ databasePath }).savedPrompts,
      savedPrompts,
    );

    // Saved prompts belong to no project, so they outlive every project.
    saveWholeState(
      createState(project, {
        activeProjectId: null,
        projects: [],
        savedPrompts,
      }),
      { databasePath },
    );
    assert.deepEqual(
      loadPersistedFullState({ databasePath }).savedPrompts,
      savedPrompts,
    );

    // Deleting and reordering is a save of the new list.
    saveWholeState(createState(project, { savedPrompts: [savedPrompts[1]] }), {
      databasePath,
    });
    assert.deepEqual(loadPersistedFullState({ databasePath }).savedPrompts, [
      savedPrompts[1],
    ]);

    // A state that says nothing about saved prompts leaves them alone.
    saveWholeState(createState(project), { databasePath });
    assert.deepEqual(loadPersistedFullState({ databasePath }).savedPrompts, [
      savedPrompts[1],
    ]);
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("saved prompts without a prompt or with a duplicate id are not saved", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const timestamp = "2026-09-01T12:00:00.000Z";
  const project = createProject("project-one", timestamp);
  const valid = createStoredSavedPrompt("prompt-one", timestamp);

  try {
    saveWholeState(
      createState(project, {
        savedPrompts: [
          valid,
          { ...valid, name: "Duplicate" },
          // No prompt text.
          {
            createdAt: timestamp,
            description: "Old",
            id: "task-pipeline",
            projectId: project.id,
            runs: [],
            step: "plan",
            title: "Old",
          },
          { prompt: "No id" },
        ],
      }),
      { databasePath },
    );

    assert.deepEqual(loadPersistedFullState({ databasePath }).savedPrompts, [
      valid,
    ]);
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("task pipeline data carried on projects is dropped on save", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const project = createProject("project-one", "2026-08-15T12:00:00.000Z");
  project.ui = {
    ...project.ui,
    kanbanCards: [{ id: "card-one", title: "Card" }],
    pipelineConfig: { plan: { prompt: "Old" } },
    pipelineTasks: [{ id: "task-old", title: "Old" }],
    taskConfig: { plan: { prompt: "Old" } },
    tasks: [{ id: "task-one", step: "plan", title: "Old" }],
    workspaceView: "pipeline",
  };

  try {
    saveWholeState(createState(project), { databasePath });

    const loaded = loadPersistedFullState({ databasePath });
    assert.deepEqual(loaded.savedPrompts, []);
    const database = getPersistedStateDatabase({ databasePath });
    // A project's UI is the workspace's, in its own row.
    const ui = JSON.parse(
      database
        .prepare("SELECT ui FROM workspace_projects WHERE project_id = ?")
        .get(project.id).ui,
    );
    for (const key of [
      "kanbanCards",
      "pipelineConfig",
      "pipelineTasks",
      "taskConfig",
      "tasks",
      "workspaceView",
    ]) {
      assert.equal(Object.hasOwn(ui, key), false, key);
    }
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("the schema stores saved prompts, and chats no longer link to tasks", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");

  try {
    const database = getPersistedStateDatabase({ databasePath });
    const columnsOf = (table) =>
      database
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((column) => column.name)
        .sort();

    assert.deepEqual(columnsOf("saved_prompts"), [
      "created_at",
      "id",
      "name",
      "prompt",
      "sort_order",
      "updated_at",
    ]);
    assert.deepEqual(columnsOf("tasks"), []);
    assert.equal(columnsOf("chats").includes("task_id"), false);
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

// When the saved prompts migration (0001) was generated.
const SAVED_PROMPTS_MIGRATION_MILLIS = 1790306296429;

// Puts a migrated database back to how it looked before saved prompts, so the
// saved prompts migration (and every later one) runs again on the next open.
const rewindSavedPromptsMigration = (databasePath, tasksTableSql) => {
  const database = getPersistedStateDatabase({ databasePath });
  database.exec(`
    DROP TABLE project_owners;
    DROP TABLE app_tokens;
    DROP TABLE host_mcp_servers;
    DROP TABLE host_settings;
    DROP TABLE saved_prompts;
    DROP TABLE device_sessions;
    DROP TABLE delegated_tasks;
    DROP TABLE chat_runs;
    DROP TABLE chat_queues;
    DROP TABLE provider_sessions;
    DROP TABLE workspace_projects;
    DROP TRIGGER chat_messages_text_delete;
    DROP TABLE chat_message_text;
    ${tasksTableSql}
    DELETE FROM __drizzle_migrations
      WHERE created_at >= ${SAVED_PROMPTS_MIGRATION_MILLIS};
  `);
  return database;
};

test("a v0.21.0 database drops the task pipeline on upgrade", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const timestamp = "2026-09-01T12:00:00.000Z";
  const project = createProject("project-one", timestamp);

  try {
    saveWholeState(createState(project), { databasePath });
    const database = rewindSavedPromptsMigration(
      databasePath,
      `
        CREATE TABLE tasks (
          id text PRIMARY KEY NOT NULL,
          project_id text NOT NULL,
          step text DEFAULT 'backlog' NOT NULL,
          title text NOT NULL,
          sort_order integer DEFAULT 0 NOT NULL,
          payload text DEFAULT '{}' NOT NULL,
          created_at text NOT NULL,
          updated_at text NOT NULL
        );
        ALTER TABLE chats ADD COLUMN task_id TEXT NULL;
        CREATE INDEX idx_chats_task ON chats (task_id);
      `,
    );
    database
      .prepare(
        `
          INSERT INTO tasks (id, project_id, step, title, created_at, updated_at)
          VALUES (?, ?, 'plan', 'Old', ?, ?)
        `,
      )
      .run("task-pipeline", project.id, timestamp, timestamp);
    closePersistedStateDatabase();

    assert.deepEqual(loadPersistedFullState({ databasePath }).savedPrompts, []);
    const upgraded = getPersistedStateDatabase({ databasePath });
    const columnsOf = (table) =>
      upgraded
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((column) => column.name);
    assert.deepEqual(columnsOf("tasks"), []);
    assert.equal(columnsOf("chats").includes("task_id"), false);
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

// When the migration retiring the Cursor provider (0011) was generated.
const RETIRE_CURSOR_MIGRATION_MILLIS = 1796082134437;

test("chats and projects saved on Cursor move to Grok on upgrade", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const timestamp = "2026-11-01T12:00:00.000Z";
  const project = {
    ...createProject("project-one", timestamp),
    model: "auto",
    provider: "cursor",
  };
  const cursorChat = createStoredChat("chat-cursor", project.id, timestamp, {
    model: "auto",
    provider: "cursor",
    remoteConversationId: "cursor-session",
    remoteConversationModel: "auto",
    remoteConversationModelSpeed: "standard",
    remoteConversationProjectPath: project.path,
  });
  const codexChat = createStoredChat("chat-codex", project.id, timestamp, {
    remoteConversationId: "codex-thread",
    remoteConversationProjectPath: project.path,
  });

  try {
    saveWholeState(
      createState(project, {
        chats: [cursorChat, codexChat],
        messagesByChatId: { [cursorChat.id]: [], [codexChat.id]: [] },
      }),
      { databasePath },
    );
    const database = getPersistedStateDatabase({ databasePath });
    const insertSession = database.prepare(
      "INSERT INTO provider_sessions (chat_id, provider, payload) VALUES (?, ?, '{}')",
    );
    insertSession.run(cursorChat.id, "cursor");
    insertSession.run(codexChat.id, "openai");
    database
      .prepare(
        "INSERT INTO config (key, value, updated_at) VALUES ('settings.cursorSelectedModels', '[\"auto\"]', ?)",
      )
      .run(timestamp);
    // Later migrations run again too: undo what they made.
    database.exec(
      `DROP TABLE project_owners; DROP TABLE app_tokens; DROP TABLE host_mcp_servers; DROP TABLE host_settings; DELETE FROM __drizzle_migrations WHERE created_at >= ${RETIRE_CURSOR_MIGRATION_MILLIS}`,
    );
    closePersistedStateDatabase();

    const loaded = loadPersistedFullState({ databasePath });
    const chatsById = Object.fromEntries(
      loaded.chats.map((chat) => [chat.id, chat]),
    );
    assert.equal(loaded.projects[0].provider, "grok");
    assert.equal(chatsById[cursorChat.id].provider, "grok");
    assert.equal(chatsById[cursorChat.id].remoteConversationId, null);
    assert.equal(chatsById[cursorChat.id].remoteConversationProjectPath, null);
    assert.equal(chatsById[codexChat.id].provider, "openai");
    assert.equal(chatsById[codexChat.id].remoteConversationId, "codex-thread");

    const upgraded = getPersistedStateDatabase({ databasePath });
    // The rows themselves move, not just their decoding: the host writes
    // raw chat rows back after a turn.
    const cursorChatRow = JSON.parse(
      upgraded
        .prepare("SELECT metadata FROM chats WHERE id = ?")
        .get(cursorChat.id).metadata,
    );
    assert.equal(cursorChatRow.modelSelection.provider, "grok");
    assert.equal(cursorChatRow.remoteConversation, undefined);
    assert.deepEqual(
      upgraded
        .prepare("SELECT chat_id, provider FROM provider_sessions")
        .all()
        .map((row) => ({ ...row })),
      [{ chat_id: codexChat.id, provider: "openai" }],
    );
    assert.equal(
      upgraded
        .prepare(
          "SELECT key FROM config WHERE key = 'settings.cursorSelectedModels'",
        )
        .get(),
      undefined,
    );
    const snapshot = upgraded
      .prepare("SELECT snapshot FROM workspace_projects WHERE project_id = ?")
      .get(project.id);
    assert.equal(JSON.parse(snapshot.snapshot).provider, "grok");
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("saved tasks from a pre-release build carry over as saved prompts", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const timestamp = "2026-09-01T12:00:00.000Z";

  try {
    saveWholeState(createState(createProject("project-one", timestamp)), {
      databasePath,
    });
    const database = rewindSavedPromptsMigration(
      databasePath,
      `
        CREATE TABLE tasks (
          id text PRIMARY KEY NOT NULL,
          title text NOT NULL,
          prompt text DEFAULT '' NOT NULL,
          sort_order integer DEFAULT 0 NOT NULL,
          created_at text NOT NULL,
          updated_at text NOT NULL
        );
      `,
    );
    database
      .prepare(
        `
          INSERT INTO tasks (id, title, prompt, sort_order, created_at, updated_at)
          VALUES (?, ?, ?, 0, ?, ?)
        `,
      )
      .run("prompt-one", "Review", "Address the review", timestamp, timestamp);
    closePersistedStateDatabase();

    assert.deepEqual(loadPersistedFullState({ databasePath }).savedPrompts, [
      {
        createdAt: timestamp,
        id: "prompt-one",
        name: "Review",
        prompt: "Address the review",
        updatedAt: timestamp,
      },
    ]);
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("a chat that moves to another project keeps its transcript", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const timestamp = "2026-08-15T12:00:00.000Z";
  const project = createProject("project-one", timestamp);
  const worktree = createProject("project-one-worktree", timestamp);
  const message = {
    id: "chat-message",
    parts: [{ text: "build it", type: "text" }],
    role: "user",
  };

  try {
    saveWholeState(
      createState(project, {
        chats: [createStoredChat("moved-chat", worktree.id, timestamp)],
        messagesByChatId: { "moved-chat": [message] },
        projects: [project, worktree],
      }),
      { databasePath },
    );

    // The chat moves and its old project is dropped in the same save. The
    // transcript is not loaded, so this save carries no messages for it.
    saveWholeState(
      createState(project, {
        chats: [createStoredChat("moved-chat", project.id, timestamp)],
      }),
      { databasePath },
    );

    const loaded = loadPersistedFullState({ databasePath });
    assert.deepEqual(
      loaded.chats.map((chat) => [chat.id, chat.projectId]),
      [["moved-chat", project.id]],
    );
    assert.deepEqual(
      loadPersistedChatMessages("moved-chat", { databasePath }),
      [message],
      "moving the chat must not cascade away its transcript",
    );

    // The same holds when the chat's new project is first saved in the very
    // save that drops its old one.
    const successor = createProject("project-two", timestamp);
    saveWholeState(
      createState(successor, {
        chats: [createStoredChat("moved-chat", successor.id, timestamp)],
        projects: [successor],
      }),
      { databasePath },
    );
    assert.deepEqual(
      loadPersistedChatMessages("moved-chat", { databasePath }),
      [message],
    );
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("new-chat and text generation settings survive a persistence round trip", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");

  try {
    const project = createProject("project-one", "2026-07-19T12:00:00.000Z");
    saveWholeState(
      {
        ...createState(project),
        settings: {
          defaultGitGenerationModelSpeed: "fast",
          defaultGitGenerationReasoningEffort: null,
          defaultPermissionMode: "ask",
          disabledProviders: ["antigravity"],
        },
      },
      { databasePath },
    );

    const loaded = loadPersistedFullState({ databasePath });
    assert.equal(loaded.settings.defaultGitGenerationModelSpeed, "fast");
    assert.equal(loaded.settings.defaultGitGenerationReasoningEffort, null);
    assert.equal(loaded.settings.defaultPermissionMode, "ask");
    assert.deepEqual(loaded.settings.disabledProviders, ["antigravity"]);
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

// ── Every persisted field survives ────────────────────────────────────
//
// A fixture where every persisted field carries a non-default value, saved
// through SQLite and loaded back. The completeness guard fails as soon as a
// field is added to the defaults without being added here, so a new field
// cannot be persisted on one side of the IPC seam only.

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const leafPaths = (value, prefix = []) =>
  isPlainObject(value) && Object.keys(value).length > 0
    ? Object.entries(value).flatMap(([key, child]) =>
        leafPaths(child, [...prefix, key]),
      )
    : [prefix];

const readPath = (value, path) =>
  path.reduce((current, key) => current?.[key], value);

const assertEveryFieldPopulated = (fixture, defaults, label) => {
  for (const path of leafPaths(defaults)) {
    const name = `${label}.${path.join(".")}`;
    const fixtureValue = readPath(fixture, path);
    assert.notEqual(
      fixtureValue,
      undefined,
      `${name} is missing from the fixture`,
    );
    assert.notEqual(
      JSON.stringify(fixtureValue),
      JSON.stringify(readPath(defaults, path)),
      `${name} must carry a non-default value so the round trip proves it`,
    );
  }
};

const FULL_CHAT_ID = "chat-full";
const FULL_TIMESTAMP = "2026-09-01T12:00:00.000Z";

const FULL_SETTINGS = {
  archiveChatsAfterDays: 14,
  autoCompactContext: false,
  anthropicSelectedModels: ["opus"],
  antigravitySelectedModels: ["gemini-3.8-flash-low"],
  defaultGitGenerationModel: "opus",
  defaultGitGenerationModelSpeed: "fast",
  defaultGitGenerationReasoningEffort: "high",
  defaultModel: "gpt-5",
  defaultModelSpeed: "fast",
  defaultPermissionMode: "ask",
  defaultReasoningEffort: "high",
  disabledProviders: ["antigravity"],
  changeCheckpoints: false,
  chatNotifications: false,
  chatNotificationSound: true,
  expandToolCalls: true,
  followAgentBrowser: true,
  groupToolCalls: true,
  grokSelectedModels: ["grok-4"],
  keybindings: { newChat: "Mod+Shift+n", toggleSidePanel: null },
  locale: "fr",
  mcpServers: [
    {
      args: ["-y", "@modelcontextprotocol/server-github"],
      command: "npx",
      createdAt: FULL_TIMESTAMP,
      enabled: true,
      env: { GITHUB_TOKEN: "token" },
      headers: {},
      id: "mcp-github",
      name: "github",
      transport: "stdio",
      url: "",
    },
  ],
  openAiSelectedModels: ["gpt-5"],
  openCodeSelectedModels: ["opencode/gpt-5"],
  showReasoningSummaries: false,
  shellPath: "/bin/zsh",
  sshHosts: [
    {
      id: "devbox",
      label: "Devbox",
      target: "me@devbox",
    },
  ],
};

const FULL_PROJECT_UI = {
  activeChatId: FULL_CHAT_ID,
  openChatIds: [FULL_CHAT_ID],
  chatColumnWidths: { [FULL_CHAT_ID]: 480 },
  chatHistoryPanelOpen: true,
  changesDiffWordWrap: false,
  fileEditorWordWrap: false,
  multiChat: true,
  panelSizes: {
    chatHistoryPanelWidth: 450,
    leftSidebarWidth: 300,
    rightPanelWidth: 600,
    terminalHeight: 320,
  },
  rightPanelOpen: false,
  rightPanelView: "terminal",
  stashItems: [
    {
      createdAt: FULL_TIMESTAMP,
      id: "stash-full",
      model: "gpt-5",
      modelSpeed: "fast",
      permissionMode: "auto-accept-edits",
      provider: "openai",
      reasoningEffort: "high",
      references: [
        {
          kind: "file",
          name: "app.tsx",
          parentPath: "src",
          path: "src/app.tsx",
        },
      ],
      text: "Ship it",
      updatedAt: FULL_TIMESTAMP,
    },
  ],
};

const FULL_PROJECT = {
  browserUrl: "http://localhost:5173",
  icon: {
    mimeType: "image/png",
    mtimeMs: 12,
    path: "/icons/full.png",
    source: "custom",
  },
  id: "project-full",
  lastUsedAt: FULL_TIMESTAMP,
  model: "gpt-5",
  modelSpeed: "fast",
  name: "Full Project",
  path: "/home/user/full-project",
  provider: "openai",
  reasoningEffort: "high",
  runCommand: "pnpm start",
  standalone: { createdAt: "2026-07-19T12:00:00.000Z", kind: "chat" },
  ui: FULL_PROJECT_UI,
  worktree: {
    baseRef: "main",
    branch: "feature/full",
    createdAt: FULL_TIMESTAMP,
    kind: "worktree",
    mainWorktreePath: "/home/user/full-project-main",
    managed: true,
    parentProjectId: "project-parent",
    repoRoot: "/home/user/full-project-main",
  },
};

const FULL_CHAT = {
  branchedFrom: { chatId: "chat-parent", messageId: "message-parent" },
  createdAt: FULL_TIMESTAMP,
  deletedAt: null,
  id: FULL_CHAT_ID,
  messageCount: 2,
  model: "opus",
  modelSpeed: "fast",
  permissionMode: "auto-accept-edits",
  pinned: true,
  projectId: FULL_PROJECT.id,
  provider: "anthropic",
  reasoningEffort: "high",
  remoteConversationId: "remote-full",
  remoteConversationModel: "opus",
  remoteConversationModelSpeed: "fast",
  remoteConversationProjectPath: "/home/user/full-project",
  sparklesPalette: "ember",
  title: "Full chat",
  updatedAt: "2026-09-02T12:00:00.000Z",
};

test("every persisted field survives a relational round trip", async () => {
  assertEveryFieldPopulated(FULL_SETTINGS, DEFAULT_SETTINGS, "settings");
  assertEveryFieldPopulated(FULL_PROJECT_UI, DEFAULT_PROJECT_UI, "project.ui");
  for (const key of Object.keys(createChatConfig(FULL_PROJECT))) {
    assert.ok(key in FULL_CHAT, `chat.${key} is missing from the fixture`);
  }

  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const messages = [
    { id: "m1", parts: [{ text: "one", type: "text" }], role: "user" },
    { id: "m2", parts: [{ text: "two", type: "text" }], role: "assistant" },
  ];

  try {
    saveWholeState(
      {
        activeBrowserTabIdByProject: { [FULL_PROJECT.id]: "tab-two" },
        activeProjectId: FULL_PROJECT.id,
        appView: "code",
        browserTabsByProject: {
          [FULL_PROJECT.id]: [
            {
              canGoBack: false,
              canGoForward: false,
              id: "tab-one",
              title: "One",
              url: "http://one",
              zoomFactor: 1,
            },
            {
              canGoBack: true,
              canGoForward: false,
              id: "tab-two",
              title: "Two",
              url: "http://two",
              zoomFactor: 1.25,
            },
          ],
        },
        chats: [FULL_CHAT],
        chatSort: "titleAsc",
        closedProjects: [],
        messagesByChatId: { [FULL_CHAT_ID]: messages },
        projects: [FULL_PROJECT],
        savedPrompts: [
          {
            createdAt: FULL_TIMESTAMP,
            id: "prompt-full",
            name: "Full",
            prompt: "Do everything",
            updatedAt: FULL_TIMESTAMP,
          },
        ],
        settings: FULL_SETTINGS,
      },
      { databasePath },
    );

    const loaded = loadPersistedFullState({ databasePath });
    assert.deepEqual(loaded.settings, FULL_SETTINGS);
    assert.deepEqual(loaded.projects, [FULL_PROJECT]);
    assert.deepEqual(loaded.chats, [FULL_CHAT]);
    assert.deepEqual(loaded.messagesByChatId, {});
    assert.equal(loaded.activeProjectId, FULL_PROJECT.id);
    assert.equal(loaded.chatSort, "titleAsc");
    assert.equal(loaded.appView, "code");
    assert.deepEqual(loaded.activeBrowserTabIdByProject, {
      [FULL_PROJECT.id]: "tab-two",
    });
    assert.equal(loaded.browserTabsByProject[FULL_PROJECT.id].length, 2);
    assert.equal(loaded.savedPrompts.length, 1);
    assert.deepEqual(
      loadPersistedChatMessages(FULL_CHAT_ID, { databasePath }),
      messages,
    );
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("a workspace save leaves the rows of hosts it does not describe", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const local = createProject("local-project", "2026-09-01T12:00:00.000Z");
  const remote = {
    ...createProject("remote-project", "2026-09-01T12:00:00.000Z"),
    hostId: "devbox",
  };
  const state = {
    activeBrowserTabIdByProject: {},
    activeProjectId: local.id,
    browserTabsByProject: {},
    chats: [],
    chatSort: "recent",
    closedProjects: [],
    messagesByChatId: {},
    settings: {},
  };

  try {
    savePersistedWorkspace(
      {
        ...state,
        describedHostIds: ["local", "devbox"],
        projects: [local, remote],
      },
      { databasePath },
    );
    // A later session where devbox never connected says nothing about it.
    savePersistedWorkspace(
      { ...state, describedHostIds: ["local"], projects: [local] },
      { databasePath },
    );

    const rows = loadPersistedState({ databasePath }).workspaceProjects;
    assert.deepEqual(
      rows.map((row) => [row.hostId, row.projectId]),
      [
        ["devbox", "remote-project"],
        ["local", "local-project"],
      ],
    );

    // Once devbox is described again without the project, its row goes.
    savePersistedWorkspace(
      { ...state, describedHostIds: ["local", "devbox"], projects: [local] },
      { databasePath },
    );
    assert.deepEqual(
      loadPersistedState({ databasePath }).workspaceProjects.map(
        (row) => row.projectId,
      ),
      ["local-project"],
    );
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("a project of a host not loaded this session only moves when saved", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const local = createProject("local-project", "2026-09-01T12:00:00.000Z");
  const remote = {
    ...createProject("remote-project", "2026-09-01T12:00:00.000Z"),
    hostId: "devbox",
    name: "App on devbox",
    ui: {
      ...createProject("x").ui,
      activeChatId: "remote-chat",
      openChatIds: ["remote-chat"],
    },
  };
  const state = {
    activeBrowserTabIdByProject: {},
    activeProjectId: local.id,
    browserTabsByProject: {},
    chats: [],
    chatSort: "recent",
    messagesByChatId: {},
    settings: {},
  };

  try {
    savePersistedWorkspace(
      {
        ...state,
        closedProjects: [],
        describedHostIds: ["local", "devbox"],
        projects: [local, remote],
      },
      { databasePath },
    );
    // A later session shows devbox's project from its snapshot, without
    // its chats (so with its open chats pruned), and the user closes it.
    savePersistedWorkspace(
      {
        ...state,
        closedProjects: [
          { ...remote, name: "stale", ui: createProject("x").ui },
        ],
        describedHostIds: ["local"],
        projects: [local],
      },
      { databasePath },
    );

    const row = loadPersistedState({ databasePath }).workspaceProjects.find(
      (entry) => entry.projectId === "remote-project",
    );
    assert.equal(row.status, "closed");
    assert.equal(row.sortOrder, 1);
    assert.deepEqual(row.ui.openChatIds, ["remote-chat"]);
    assert.equal(row.snapshot.name, "App on devbox");
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("a project of a host not loaded this session still gets a row when it has none", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const local = createProject("local-project", "2026-09-01T12:00:00.000Z");
  const remote = {
    ...createProject("remote-project", "2026-09-01T12:00:00.000Z"),
    hostId: "devbox",
    name: "App on devbox",
  };

  try {
    savePersistedWorkspace(
      {
        activeBrowserTabIdByProject: {},
        activeProjectId: remote.id,
        browserTabsByProject: {},
        chats: [],
        chatSort: "recent",
        closedProjects: [],
        describedHostIds: ["local"],
        messagesByChatId: {},
        projects: [local, remote],
        settings: {},
      },
      { databasePath },
    );

    const row = loadPersistedState({ databasePath }).workspaceProjects.find(
      (entry) => entry.projectId === "remote-project",
    );
    assert.equal(row?.hostId, "devbox");
    assert.equal(row?.status, "open");
    assert.equal(row?.snapshot.name, "App on devbox");
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("a pre-relational database is imported: catalog, transcripts and workspace rows", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const timestamp = "2026-01-02T12:00:00.000Z";
  const open = createProject("project-open", timestamp);
  const closed = createProject("project-closed", timestamp);
  open.ui.activeChatId = "chat-one";
  open.ui.openChatIds = ["chat-one"];
  const savedPrompt = createStoredSavedPrompt("prompt-one", timestamp);

  // What a build before the relational tables left behind: one JSON blob.
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(
    "CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)",
  );
  legacy
    .prepare("INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?)")
    .run(
      "ide-state",
      JSON.stringify(
        createState(open, {
          chats: [createStoredChat("chat-one", open.id, timestamp)],
          closedProjects: [closed],
          messagesByChatId: {
            "chat-one": [{ id: "message-one", parts: [], role: "user" }],
          },
          savedPrompts: [savedPrompt],
        }),
      ),
      timestamp,
    );
  legacy.close();

  try {
    assert.equal(importLegacyStateDatabase(databasePath), true);
    // Once: the catalog has its chats now.
    assert.equal(importLegacyStateDatabase(databasePath), false);
    const workspace = loadPersistedState({ databasePath });
    assert.deepEqual(
      workspace.workspaceProjects.map((row) => [
        row.projectId,
        row.status,
        row.sortOrder,
      ]),
      [
        [open.id, "open", 0],
        [closed.id, "closed", 1],
      ],
    );
    assert.equal(workspace.activeProjectId, open.id);
    assert.deepEqual(
      workspace.savedPrompts.map((prompt) => prompt.id),
      [savedPrompt.id],
    );

    const loaded = loadPersistedFullState({ databasePath });
    assert.equal(loaded.projects[0]?.ui.activeChatId, "chat-one");
    assert.deepEqual(
      loadPersistedChatMessages("chat-one", { databasePath }).map(
        (message) => message.id,
      ),
      ["message-one"],
    );
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("a workspace load waits for the changes queued before it, off the main thread", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-queue-"));
  const databasePath = path.join(directory, "state.db");
  const queue = createWorkspaceSaveQueue({ databasePath });

  try {
    const saved = queue.write("workspace-changes", {
      config: { chatSort: "titleAsc" },
      upsertRows: [
        {
          hostId: "local",
          lastUsedAt: null,
          projectId: "p1",
          snapshot: { id: "p1", path: "/work/p1" },
          sortOrder: 0,
          status: "open",
          ui: {},
        },
      ],
    });
    // Not awaited: the load is queued behind it and must see it.
    const loaded = await queue.read("workspace");

    assert.equal(await saved, true);
    assert.equal(loaded.chatSort, "titleAsc");
    assert.deepEqual(
      loaded.workspaceProjects.map((row) => row.projectId),
      ["p1"],
    );
    // The Host's writes go to its own queue, not this one.
    await assert.rejects(
      queue.write("catalog-changes", {}),
      /Unknown state write/,
    );
  } finally {
    await queue.flushAndClose();
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("an install id is created once, then read back once saved", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  try {
    const created = readOrCreatePersistedInstallId({ databasePath });
    assert.equal(created.created, true);
    assert.match(created.installId, /^[0-9a-f-]{36}$/);
    writeWorkspace("config", installIdConfigValue(created.installId), {
      databasePath,
    });
    assert.deepEqual(readOrCreatePersistedInstallId({ databasePath }), {
      created: false,
      installId: created.installId,
    });
  } finally {
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("a pre-relational database a Host holds is left to that Host", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-test-"));
  const databasePath = path.join(directory, "state.db");
  const timestamp = "2026-01-02T12:00:00.000Z";
  const project = createProject("project-held", timestamp);
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(
    "CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)",
  );
  legacy
    .prepare("INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?)")
    .run(
      "ide-state",
      JSON.stringify(
        createState(project, {
          chats: [createStoredChat("chat-held", project.id, timestamp)],
        }),
      ),
      timestamp,
    );
  legacy.close();

  const releaseHost = acquireStateLock(databasePath, { kind: "host" });
  try {
    assert.throws(
      () => importLegacyStateDatabase(databasePath),
      /Stop the Host/,
    );
    // Not opened to write: no relational tables yet.
    const probe = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.equal(
        probe
          .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = ?")
          .get("chats").count,
        0,
      );
    } finally {
      probe.close();
    }
    releaseHost();
    assert.equal(importLegacyStateDatabase(databasePath), true);
    assert.deepEqual(
      loadPersistedCatalog({ databasePath }).chats.map((chat) => chat.id),
      ["chat-held"],
    );
  } finally {
    releaseHost();
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("the mixed upgrade fixture round-trips through the legacy row format", async () => {
  const { default: fixture } = await import("./fixtures/mixed-workspace.json", {
    with: { type: "json" },
  });
  const dir = await mkdtemp(path.join(tmpdir(), "dream-mixed-"));
  const options = { databasePath: path.join(dir, "workspace.db") };
  try {
    writeWorkspace(
      "workspace-changes",
      {
        config: {
          hostConnections: fixture.hostConnections,
          activeProjectId: fixture.activeProjectId,
          "settings.sshHosts": fixture.settings.sshHosts,
          "settings.locale": fixture.settings.locale,
        },
        upsertRows: fixture.workspaceProjects,
        savedPrompts: fixture.savedPrompts,
      },
      options,
    );
    closePersistedStateDatabase();
    const state = loadPersistedState(options);
    assert.equal(state.workspaceProjects.length, 3);
    for (const row of fixture.workspaceProjects)
      assert.deepEqual(
        state.workspaceProjects.find(
          (entry) => entry.projectId === row.projectId,
        ),
        row,
      );
    assert.deepEqual(state.hostConnections, fixture.hostConnections);
  } finally {
    closePersistedStateDatabase();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
