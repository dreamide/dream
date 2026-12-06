// Durable Bot records. Every write runs on the one catalog writer
// (state-writes.js); a Bot's Project, home chat and record are created and
// removed together, in one transaction.

import { projectFromRow } from "@dream/protocol/catalog-entries.js";
import { normalizeModelSpeed } from "@dream/protocol/model-selection.js";
import { applyCatalogChanges, loadChat } from "./catalog-store.js";

const parseJson = (value, fallback) => {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

/**
 * An MCP server as every client may see it: the names of its environment
 * variables and headers, never their values, which are credentials only
 * the host's turns use.
 */
const sharedMcpServer = (server) => {
  const { env, headers, ...rest } = server ?? {};
  return {
    ...rest,
    env: {},
    envKeys: Object.keys(env ?? {}),
    headers: {},
    headerKeys: Object.keys(headers ?? {}),
  };
};

/**
 * A `bots` row as the catalog shares it, with its MCP servers' secrets
 * left out; `secrets` keeps them, for the host's own turns.
 */
export const botFromRow = (row, { secrets = false } = {}) => ({
  id: row.id,
  projectId: row.project_id,
  homeChatId: row.home_chat_id,
  name: row.name,
  avatar: parseJson(row.avatar, {}),
  provider: row.provider,
  model: row.model,
  modelSpeed: normalizeModelSpeed(row.model_speed),
  reasoningEffort: row.reasoning_effort ?? null,
  permissionLimit: row.permission_limit,
  mcpServers: secrets
    ? parseJson(row.mcp_servers, [])
    : parseJson(row.mcp_servers, []).map(sharedMcpServer),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** Every Bot on this host, oldest first. */
export const readBots = (database) =>
  database
    .prepare("SELECT * FROM bots ORDER BY created_at, id")
    .all()
    .map(botFromRow);

/** One Bot, or null; `secrets` keeps its MCP servers' credentials. */
export const readBot = (database, { id, secrets = false }) => {
  const row = database.prepare("SELECT * FROM bots WHERE id = ?").get(id);
  return row ? botFromRow(row, { secrets }) : null;
};

/** The ids of every chat of a Bot, its home chat and run chats alike. */
export const readBotChatIds = (database, { id }) =>
  database
    .prepare(
      "SELECT chats.id FROM chats JOIN bots ON bots.project_id = chats.project_id WHERE bots.id = ?",
    )
    .all(id)
    .map((row) => row.id);

/** The Bot whose Project is `projectId`, or null. */
export const readBotByProject = (database, { projectId }) => {
  const row = database
    .prepare("SELECT * FROM bots WHERE project_id = ?")
    .get(projectId);
  return row ? botFromRow(row) : null;
};

/** The Bot whose Project holds `chatId`, or null. */
export const readBotByChat = (database, { chatId }) => {
  const row = database
    .prepare(
      "SELECT bots.* FROM bots JOIN chats ON chats.project_id = bots.project_id WHERE chats.id = ?",
    )
    .get(chatId);
  return row ? botFromRow(row) : null;
};

const loadProject = (database, projectId) => {
  const row = database
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(projectId);
  return row
    ? projectFromRow(
        { ...row, metadata: parseJson(row.metadata, {}) },
        { lastUsedAt: null, ui: undefined },
      )
    : null;
};

/** The columns an update may change, by the field that names each. */
const UPDATABLE = {
  avatar: ["avatar", (value) => JSON.stringify(value ?? {})],
  mcpServers: ["mcp_servers", (value) => JSON.stringify(value ?? [])],
  model: ["model", String],
  modelSpeed: ["model_speed", normalizeModelSpeed],
  name: ["name", String],
  permissionLimit: ["permission_limit", String],
  provider: ["provider", String],
  reasoningEffort: ["reasoning_effort", (value) => value ?? null],
};

/**
 * One Bot write, in the caller's transaction:
 *
 * - `create` `{ project, chat, bot }`: the Bot's Project and home chat (as
 *   catalog changes) and its record, all or nothing.
 * - `update` `{ id, fields }`: the record's changed fields; a new name
 *   renames its Project too, and a new model is its Project's model.
 * - `remove` `{ id }`: its Project, which takes its chats, runs and record
 *   with it.
 *
 * Returns the Bot as written (or removed), the catalog changes applied and
 * the Project when it changed.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ type: "create" | "update" | "remove", [key: string]: any }} operation
 */
export function writeBots(database, operation) {
  const now = new Date().toISOString();
  if (operation.type === "create") {
    const { project, chat, bot } = operation;
    const changes = applyCatalogChanges(
      database,
      { chats: [chat], projects: [project] },
      now,
      { bots: true },
    );
    if (
      !changes.projectIds.includes(project.id) ||
      !changes.chatIds.includes(chat.id)
    ) {
      throw new Error(
        changes.conflicts.length > 0
          ? `${changes.conflicts[0].path} already belongs to another project.`
          : "Unable to create the bot's project.",
      );
    }
    database
      .prepare(
        `INSERT INTO bots (id, project_id, home_chat_id, name, avatar, provider,
          model, model_speed, reasoning_effort, permission_limit, mcp_servers, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        bot.id,
        project.id,
        chat.id,
        bot.name,
        JSON.stringify(bot.avatar ?? {}),
        bot.provider,
        bot.model,
        normalizeModelSpeed(bot.modelSpeed),
        bot.reasoningEffort ?? null,
        bot.permissionLimit,
        JSON.stringify(bot.mcpServers ?? []),
        now,
        now,
      );
    return {
      bot: readBot(database, { id: bot.id }),
      changes,
      project: loadProject(database, project.id),
    };
  }
  if (operation.type === "update") {
    const existing = readBot(database, { id: operation.id });
    if (!existing) return { bot: null, changes: null, project: null };
    const fields = operation.fields ?? {};
    const sets = [];
    const values = [];
    for (const [field, [column, encode]] of Object.entries(UPDATABLE)) {
      if (!Object.hasOwn(fields, field)) continue;
      sets.push(`${column} = ?`);
      values.push(encode(fields[field]));
    }
    if (sets.length > 0) {
      database
        .prepare(
          `UPDATE bots SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`,
        )
        .run(...values, now, operation.id);
    }
    let projectChanged = false;
    if (Object.hasOwn(fields, "name") && fields.name !== existing.name) {
      database
        .prepare("UPDATE projects SET name = ?, updated_at = ? WHERE id = ?")
        .run(String(fields.name), now, existing.projectId);
      projectChanged = true;
    }
    // The Project's model is what a new chat in it starts on, and the home
    // chat, which is the Bot's own conversation, moves to it too.
    let chats = [];
    if (
      ["model", "modelSpeed", "provider", "reasoningEffort"].some((field) =>
        Object.hasOwn(fields, field),
      )
    ) {
      const bot = readBot(database, { id: operation.id });
      const setModel = (table, id) =>
        database
          .prepare(
            `UPDATE ${table} SET metadata = json_set(metadata,
              '$.modelSelection.provider', ?, '$.modelSelection.model', ?,
              '$.modelSelection.modelSpeed', ?,
              '$.modelSelection.reasoningEffort', ?), updated_at = ? WHERE id = ?`,
          )
          .run(
            bot.provider,
            bot.model,
            bot.modelSpeed,
            bot.reasoningEffort,
            now,
            id,
          );
      setModel("projects", existing.projectId);
      setModel("chats", existing.homeChatId);
      projectChanged = true;
      const home = loadChat(database, existing.homeChatId);
      if (home) chats = [home];
    }
    const project = projectChanged
      ? loadProject(database, existing.projectId)
      : null;
    return {
      bot: readBot(database, { id: operation.id }),
      changes: chats.length > 0 ? { chats } : null,
      project,
    };
  }
  if (operation.type === "remove") {
    const existing = readBot(database, { id: operation.id });
    if (!existing) return { bot: null, changes: null, project: null };
    const project = loadProject(database, existing.projectId);
    const changes = applyCatalogChanges(
      database,
      { removedProjectIds: [existing.projectId] },
      now,
      { bots: true },
    );
    return { bot: existing, changes, project };
  }
  throw new Error("Unknown bot operation.");
}
