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

/**
 * A Bot: a named, persistent agent on this host (packages/host/src/host/bots.js).
 * Its Project is a standalone project of kind `bot` whose folder is the
 * bot home; removing that Project removes the bot.
 */
export const bots = sqliteTable(
  "bots",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    homeChatId: text("home_chat_id").notNull(),
    name: text("name").notNull(),
    avatar: text("avatar").notNull().default("{}"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    modelSpeed: text("model_speed").notNull().default("standard"),
    reasoningEffort: text("reasoning_effort"),
    permissionLimit: text("permission_limit")
      .notNull()
      .default("auto-accept-edits"),
    mcpServers: text("mcp_servers").notNull().default("[]"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("bots_avatar_json", sql`json_valid(${table.avatar})`),
    check("bots_mcp_servers_json", sql`json_valid(${table.mcpServers})`),
    uniqueIndex("bots_project_unique").on(table.projectId),
  ],
);

/**
 * When a Bot works on its own (packages/host/src/host/bot-scheduler.js). `kind` is
 * `cron` (a cron expression in `timezone`), `interval` (minutes, counted
 * from `created_at`) or `once` (an ISO time). Removing the Bot removes its
 * schedules.
 */
export const botSchedules = sqliteTable(
  "bot_schedules",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    spec: text("spec").notNull(),
    timezone: text("timezone").notNull(),
    prompt: text("prompt").notNull(),
    enabled: integer("enabled").notNull().default(1),
    nextRunAt: text("next_run_at"),
    lastRunAt: text("last_run_at"),
    missedPolicy: text("missed_policy").notNull().default("run-once"),
    createdBy: text("created_by").notNull().default("user"),
    // For a schedule a Bot made: the most permission its runs get, the
    // permission of the turn that made or last changed it.
    permissionCeiling: text("permission_ceiling"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_bot_schedules_bot").on(table.botId),
    index("idx_bot_schedules_due")
      .on(table.nextRunAt)
      .where(sql`${table.enabled} = 1`),
  ],
);

/**
 * One time a Bot worked on its own, or was due to and did not: a run of a
 * schedule or a Run now. `run_id` is its Chat run, whose status is the run's
 * until it is `skipped` or `missed` (with `reason`). A schedule's occurrence
 * is claimed once: its `scheduled_for` is unique per schedule.
 */
export const botRuns = sqliteTable(
  "bot_runs",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    scheduleId: text("schedule_id").references(() => botSchedules.id, {
      onDelete: "set null",
    }),
    chatId: text("chat_id").references(() => chats.id, {
      onDelete: "set null",
    }),
    runId: text("run_id"),
    trigger: text("trigger").notNull(),
    scheduledFor: text("scheduled_for"),
    firedAt: text("fired_at").notNull(),
    status: text("status").notNull(),
    reason: text("reason"),
    finishedAt: text("finished_at"),
    notified: integer("notified").notNull().default(0),
    pinned: integer("pinned").notNull().default(0),
  },
  (table) => [
    uniqueIndex("bot_runs_occurrence_unique").on(
      table.scheduleId,
      table.scheduledFor,
    ),
    index("idx_bot_runs_bot").on(table.botId, desc(table.firedAt)),
    index("idx_bot_runs_run").on(table.runId),
  ],
);

/**
 * What a Bot told its user (packages/host/src/host/bot-notification-store.js): a
 * `message` it chose to send (`notify_user`), or a run of its that `failed`
 * or waits on an `approval`. `read_at` is shared by every client of the
 * host; `delivered_at` is set when one client claims it to show, so it is
 * shown once.
 */
export const botNotifications = sqliteTable(
  "bot_notifications",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => botRuns.id, {
      onDelete: "set null",
    }),
    chatId: text("chat_id").references(() => chats.id, {
      onDelete: "set null",
    }),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    urgency: text("urgency").notNull().default("normal"),
    createdAt: text("created_at").notNull(),
    readAt: text("read_at"),
    deliveredAt: text("delivered_at"),
  },
  (table) => [
    index("idx_bot_notifications_bot").on(table.botId, desc(table.createdAt)),
    index("idx_bot_notifications_undelivered")
      .on(table.createdAt)
      .where(sql`${table.deliveredAt} IS NULL`),
  ],
);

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
