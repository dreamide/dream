import { desc, sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const schemaMigrations = sqliteTable("schema_migrations", {
  version: integer("version").primaryKey(),
  appliedAt: text("applied_at").notNull(),
});

export const config = sqliteTable(
  "config",
  {
    key: text("key").primaryKey(),
    value: text("value").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [check("config_value_json", sql`json_valid(${table.value})`)],
);

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    path: text("path").notNull(),
    normalizedPath: text("normalized_path").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("open"),
    sortOrder: integer("sort_order").notNull().default(0),
    metadata: text("metadata").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("projects_metadata_json", sql`json_valid(${table.metadata})`),
    index("idx_projects_status_order").on(table.status, table.sortOrder),
    uniqueIndex("projects_normalized_path_unique").on(table.normalizedPath),
  ],
);

export const chats = sqliteTable(
  "chats",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    metadata: text("metadata").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    check("chats_metadata_json", sql`json_valid(${table.metadata})`),
    index("idx_chats_project_updated").on(
      table.projectId,
      table.deletedAt,
      table.updatedAt,
    ),
  ],
);

export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    sortOrder: integer("sort_order").notNull(),
    payload: text("payload").notNull(),
    metadata: text("metadata").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    check("chat_messages_payload_json", sql`json_valid(${table.payload})`),
    check("chat_messages_metadata_json", sql`json_valid(${table.metadata})`),
    index("idx_chat_messages_chat_order").on(table.chatId, table.sortOrder),
  ],
);

export const htmlDocuments = sqliteTable(
  "html_documents",
  {
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    attachmentId: text("attachment_id").notNull(),
    // Null only between publication and the transcript writer's next save.
    messageRow: text("message_row").references(() => chatMessages.id, {
      onDelete: "cascade",
    }),
    html: text("html").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chatId, table.attachmentId] }),
    index("idx_html_documents_message").on(table.messageRow),
  ],
);

/**
 * Saved prompts the user runs in a project's chat whenever needed.
 * App-wide, so every project sees the same list.
 */
export const savedPrompts = sqliteTable(
  "saved_prompts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    prompt: text("prompt").notNull().default(""),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_saved_prompts_order").on(table.sortOrder)],
);

/**
 * One client's workspace entry for a project on some host: whether it is
 * open (and where in the tab strip), its per-project UI, and when it was last
 * used. The project itself belongs to that host's catalog (`projects` on the
 * host); `snapshot` caches its catalog fields so the project can be shown
 * while the host is unreachable.
 */
export const workspaceProjects = sqliteTable(
  "workspace_projects",
  {
    hostId: text("host_id").notNull(),
    projectId: text("project_id").notNull(),
    status: text("status").notNull().default("open"),
    sortOrder: integer("sort_order").notNull().default(0),
    ui: text("ui").notNull().default("{}"),
    lastUsedAt: text("last_used_at"),
    snapshot: text("snapshot").notNull().default("{}"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.hostId, table.projectId] }),
    check("workspace_projects_ui_json", sql`json_valid(${table.ui})`),
    check(
      "workspace_projects_snapshot_json",
      sql`json_valid(${table.snapshot})`,
    ),
    index("idx_workspace_projects_status_order").on(
      table.status,
      table.sortOrder,
    ),
  ],
);

/**
 * The prose of each transcript message (its text parts, joined by U+001F),
 * which transcript search reads instead of whole payloads. Derived: the
 * save path writes it beside each message (saveChatMessages), and a trigger
 * (migration 0003) removes it with its message. A message without text
 * parts has no row.
 */
export const chatMessageText = sqliteTable("chat_message_text", {
  messageRow: text("message_row").primaryKey(),
  messageId: text("message_id"),
  text: text("text").notNull(),
});

export const chatQueues = sqliteTable("chat_queues", {
  chatId: text("chat_id")
    .primaryKey()
    .references(() => chats.id, { onDelete: "cascade" }),
  paused: integer("paused").notNull().default(0),
});

export const providerSessions = sqliteTable(
  "provider_sessions",
  {
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    payload: text("payload").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chatId, table.provider] }),
    check("provider_sessions_payload_json", sql`json_valid(${table.payload})`),
  ],
);

export const delegatedTasks = sqliteTable(
  "delegated_tasks",
  {
    id: text("id").primaryKey(),
    parentChatId: text("parent_chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    parentRunId: text("parent_run_id")
      .notNull()
      .references(() => chatRuns.id, { onDelete: "cascade" }),
    childChatId: text("child_chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("idx_delegated_tasks_parent").on(table.parentChatId),
    index("idx_delegated_tasks_parent_run").on(table.parentRunId),
    index("idx_delegated_tasks_child").on(table.childChatId),
  ],
);

export const chatRuns = sqliteTable(
  "chat_runs",
  {
    id: text("id").primaryKey(),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    status: text("status").notNull(),
    request: text("request").notNull(),
    error: text("error"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_chat_runs_queue").on(table.chatId, table.status, table.position),
    index("idx_chat_runs_chat_position").on(table.chatId, desc(table.position)),
    index("idx_chat_runs_live")
      .on(table.status)
      .where(sql`${table.status} IN ('running', 'waiting')`),
    check("chat_runs_request_json", sql`json_valid(${table.request})`),
  ],
);

// A prompt the Host sends in a new chat of its Project at set times
// (host/schedule-store.js). `next_at` is null while it is paused and once a
// one-off time has passed; `skipped` holds the times passed over since its
// last chat.
export const schedules = sqliteTable(
  "schedules",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull().default(""),
    prompt: text("prompt").notNull(),
    mentions: text("mentions").notNull().default("{}"),
    kind: text("kind").notNull(),
    spec: text("spec").notNull(),
    timezone: text("timezone").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    modelSpeed: text("model_speed").notNull(),
    reasoningEffort: text("reasoning_effort"),
    permissionMode: text("permission_mode").notNull(),
    enabled: integer("enabled").notNull().default(1),
    nextAt: text("next_at"),
    skipped: text("skipped"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("schedules_mentions_json", sql`json_valid(${table.mentions})`),
    check(
      "schedules_skipped_json",
      sql`${table.skipped} IS NULL OR json_valid(${table.skipped})`,
    ),
    index("idx_schedules_project").on(table.projectId),
    index("idx_schedules_next").on(table.nextAt),
  ],
);

// The latest attempt's transcript rows. Retrying preserves the original
// request for deduplication while replacing the result association.
export const runAttempts = sqliteTable("run_attempts", {
  runId: text("run_id")
    .primaryKey()
    .references(() => chatRuns.id, { onDelete: "cascade" }),
  promptRow: text("prompt_row"),
  replyRow: text("reply_row"),
});

// A paired device's session on this host (packages/host/src/host/auth/). Only a
// verifier of its secret is stored; the bearer secret never is.
export const deviceSessions = sqliteTable(
  "device_sessions",
  {
    id: text("id").primaryKey(),
    deviceName: text("device_name").notNull(),
    clientKind: text("client_kind").notNull(),
    scopes: text("scopes").notNull(),
    verifier: text("verifier").notNull(),
    grantedBy: text("granted_by").notNull(),
    createdAt: text("created_at").notNull(),
    lastUsedAt: text("last_used_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    check("device_sessions_scopes_json", sql`json_valid(${table.scopes})`),
  ],
);

// An App token on this host (packages/host/src/host/auth/): a credential an operator
// gives an app or workflow, with the Grant it carries. Only a verifier of
// its secret is stored; the bearer secret never is.
export const appTokens = sqliteTable(
  "app_tokens",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    scopes: text("scopes").notNull(),
    reach: text("reach").notNull(),
    permissionCeiling: text("permission_ceiling").notNull(),
    origins: text("origins").default("[]").notNull(),
    verifier: text("verifier").notNull(),
    grantedBy: text("granted_by").notNull(),
    createdAt: text("created_at").notNull(),
    lastUsedAt: text("last_used_at"),
    expiresAt: text("expires_at"),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    check("app_tokens_scopes_json", sql`json_valid(${table.scopes})`),
    check("app_tokens_reach_json", sql`json_valid(${table.reach})`),
    check("app_tokens_origins_json", sql`json_valid(${table.origins})`),
  ],
);

// The App token that created a Project, for a Grant whose reach is its own
// Projects. Kept apart from the Project's row, which every client reads.
export const projectOwners = sqliteTable("project_owners", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  appTokenId: text("app_token_id").notNull(),
  createdAt: text("created_at").notNull(),
});

// The Host's own settings: run defaults every client shares. One row per
// setting, its value as JSON (host/host-settings-store.js).
export const hostSettings = sqliteTable(
  "host_settings",
  {
    key: text("key").primaryKey(),
    value: text("value").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("host_settings_value_json", sql`json_valid(${table.value})`),
  ],
);

// The MCP servers the Host gives its runs. Secret values (environment
// values, headers) are not here: they are in the Host's secrets file, and
// `definition` names only their keys.
export const hostMcpServers = sqliteTable(
  "host_mcp_servers",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    definition: text("definition").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "host_mcp_servers_definition_json",
      sql`json_valid(${table.definition})`,
    ),
    uniqueIndex("host_mcp_servers_name_unique").on(table.name),
  ],
);
