// The desktop's workspace database: its config and settings, legacy prompts,
// and which projects are open where (`config`, `saved_prompts`,
// `workspace_projects`). It is stored through the Host's storage engine
// (@dream/host/storage) and migrated with the Host's migration set, which
// every state database shares; the desktop registers its own writes and
// reads here (`workspaceWriteSet`), served by its own save worker
// (workspace-save-worker.js).
//
// This module is I/O only. What a project, a chat or a setting looks like,
// what deserves to be saved, and how a stored value is repaired on load are
// all decided by the shared codec
// (@dream/desktop-shared/persisted-state-codec.js), which the renderer uses
// too.
//
// A state database from before the relational schema held one blob
// (`app_state`); `importLegacyState` splits it into the Host's catalog
// (through the Host's own writes) and the workspace, once, at startup.

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  decodePersistedState,
  encodePersistedState,
  stateFromConfig,
  stateToConfig,
  workspaceRowsOf,
} from "@dream/desktop-shared/persisted-state-codec.js";
import { WORKSPACE_MOVE_COLUMNS } from "@dream/desktop-shared/workspace-rows.js";
import {
  CATALOG_WRITE_SET,
  resolveStateDatabasePath,
  STATE_MIGRATIONS_FOLDER,
} from "@dream/host/state";
import {
  acquireStateLock,
  closeStateDatabase,
  createStateSaveQueue,
  openStateDatabase,
  openStateReader,
  runInTransaction,
  runStateWrite,
  StateLockedError,
  tableExists,
} from "@dream/host/storage";
import { isRecord } from "@dream/protocol/is-record.js";

const INSTALL_ID_CONFIG_KEY = "installId";
const THEME_PREFERENCES_CONFIG_KEY = "themePreferences";

function toJson(value) {
  return JSON.stringify(value === undefined ? null : value);
}

function parseJson(value, fallback) {
  if (typeof value !== "string" || !value.trim()) {
    return fallback;
  }

  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function isUuidV4(value) {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function saveSavedPromptsToRelationalDatabase(database, savedPrompts, now) {
  const existingCreatedAt = new Map(
    database
      .prepare("SELECT id, created_at FROM saved_prompts")
      .all()
      .map((row) => [row.id, row.created_at]),
  );
  const insertSavedPrompt = database.prepare(
    `
      INSERT INTO saved_prompts (id, name, prompt, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        prompt = excluded.prompt,
        sort_order = excluded.sort_order,
        updated_at = excluded.updated_at
    `,
  );
  const persistedIds = [];

  for (const savedPrompt of savedPrompts) {
    if (
      !isRecord(savedPrompt) ||
      typeof savedPrompt.id !== "string" ||
      !savedPrompt.id.trim() ||
      typeof savedPrompt.prompt !== "string" ||
      persistedIds.includes(savedPrompt.id)
    ) {
      continue;
    }

    const createdAt =
      nonEmptyString(savedPrompt.createdAt) ??
      existingCreatedAt.get(savedPrompt.id) ??
      now;
    insertSavedPrompt.run(
      savedPrompt.id,
      typeof savedPrompt.name === "string" ? savedPrompt.name : "",
      savedPrompt.prompt,
      persistedIds.length,
      createdAt,
      nonEmptyString(savedPrompt.updatedAt) ?? createdAt,
    );
    persistedIds.push(savedPrompt.id);
  }

  if (persistedIds.length === 0) {
    database.prepare("DELETE FROM saved_prompts").run();
  } else {
    database
      .prepare(
        `DELETE FROM saved_prompts WHERE id NOT IN (${persistedIds
          .map(() => "?")
          .join(", ")})`,
      )
      .run(...persistedIds);
  }
}

function loadSavedPromptsFromRelationalDatabase(database) {
  if (!tableExists(database, "saved_prompts")) {
    return [];
  }

  return database
    .prepare("SELECT * FROM saved_prompts ORDER BY sort_order, created_at, id")
    .all()
    .map((row) => ({
      createdAt: row.created_at,
      id: row.id,
      name: row.name,
      prompt: row.prompt,
      updatedAt: row.updated_at,
    }));
}

function readConfig(database) {
  const rows = database.prepare("SELECT key, value FROM config").all();
  const config = {};

  for (const row of rows) {
    if (typeof row?.key === "string") {
      config[row.key] = parseJson(row.value, null);
    }
  }

  return config;
}

function loadLegacyAppState(database) {
  if (!tableExists(database, "app_state")) {
    return null;
  }

  const row = database
    .prepare("SELECT value FROM app_state WHERE key = ? LIMIT 1")
    .get("ide-state");
  const state = parseJson(row?.value, null);
  return isRecord(state) ? state : null;
}

function hasRelationalState(database) {
  if (!tableExists(database, "projects") || !tableExists(database, "config")) {
    return false;
  }

  const projectCount = database
    .prepare("SELECT COUNT(*) AS count FROM projects")
    .get().count;
  const configCount = database
    .prepare("SELECT COUNT(*) AS count FROM config")
    .get().count;

  return projectCount > 0 || configCount > 0;
}

function getTableRowCount(database, tableName) {
  if (!tableExists(database, tableName)) {
    return 0;
  }

  return database.prepare(`SELECT COUNT(*) AS count FROM ${tableName}`).get()
    .count;
}

function stateHasChats(state) {
  if (!isRecord(state)) {
    return false;
  }

  return (
    Array.isArray(state.chats) &&
    state.chats.some((chat) => isRecord(chat) && typeof chat.id === "string")
  );
}

function shouldImportLegacyState(database, legacyState, hadRelationalState) {
  if (!stateHasChats(legacyState)) {
    return false;
  }

  if (
    hadRelationalState &&
    database
      .prepare("SELECT 1 FROM config WHERE key='desktop.legacyImported'")
      .get()
  )
    return false;
  if (!hadRelationalState) {
    return true;
  }

  return getTableRowCount(database, "chats") === 0;
}

function writeConfig(database, key, value, updatedAt) {
  database
    .prepare(
      `
        INSERT INTO config (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `,
    )
    .run(key, toJson(value), updatedAt);
}

/**
 * Writers for `workspace_projects` rows. `upsert` writes a whole row;
 * `move` only moves a row that exists (status and place: its UI and
 * snapshot were saved by a window that had its host's chats), and writes a
 * whole one where there is none yet.
 */
function workspaceRowWriters(database, now) {
  const statement = (onConflict) =>
    database.prepare(
      `
        INSERT INTO workspace_projects (
          host_id, project_id, status, sort_order, ui, last_used_at,
          snapshot, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(host_id, project_id) DO UPDATE SET ${onConflict}
      `,
    );
  const upsert = statement(`
    status = excluded.status,
    sort_order = excluded.sort_order,
    ui = excluded.ui,
    last_used_at = excluded.last_used_at,
    snapshot = excluded.snapshot,
    updated_at = excluded.updated_at
  `);
  const move = statement(
    [...Object.values(WORKSPACE_MOVE_COLUMNS), "updated_at"]
      .map((column) => `${column} = excluded.${column}`)
      .join(", "),
  );
  const write = (prepared) => (row) =>
    prepared.run(
      row.hostId,
      row.projectId,
      row.status,
      row.sortOrder,
      toJson(row.ui),
      row.lastUsedAt,
      toJson(row.snapshot),
      now,
    );
  return { move: write(move), upsert: write(upsert) };
}

const isWorkspaceRow = (row) =>
  isRecord(row) &&
  typeof row.hostId === "string" &&
  row.hostId.trim() !== "" &&
  typeof row.projectId === "string" &&
  row.projectId.trim() !== "" &&
  (row.status === "open" || row.status === "closed") &&
  Number.isInteger(row.sortOrder) &&
  (row.lastUsedAt === null || typeof row.lastUsedAt === "string");

/**
 * Saves what changed in the client's workspace, as the renderer worked it
 * out (store/workspace-save.ts): only the config keys, saved prompts and
 * `workspace_projects` rows that differ from its last save. Rows of a host
 * the renderer does not describe come as `moveRows`. It is the
 * `workspace-changes` write (workspaceWriteSet), which runs it in a
 * transaction.
 */
export function saveWorkspaceChanges(database, changes) {
  if (!isRecord(changes)) {
    return false;
  }

  if (
    database
      .prepare("SELECT 1 FROM config WHERE key='desktop.workspaceOwner'")
      .get()
  ) {
    for (const group of [
      changes.upsertRows,
      changes.moveRows,
      changes.removeRows,
    ]) {
      if (
        group !== undefined &&
        (!Array.isArray(group) ||
          group.some(
            (row) =>
              !isRecord(row) ||
              row.hostId !== "local" ||
              (row.snapshot?.hostId != null && row.snapshot.hostId !== "local"),
          ))
      )
        throw new Error("Foreign workspace row");
    }
    if (
      Object.keys(changes.config ?? {}).some(
        (key) =>
          key.startsWith("desktop.") ||
          key === "workspaceDatabase.migratedFrom",
      )
    )
      throw new Error("Reserved workspace key");
  }
  const now = new Date().toISOString();
  const config = isRecord(changes.config) ? changes.config : {};
  for (const [key, value] of Object.entries(config)) {
    writeConfig(database, key, value, now);
  }

  if (Array.isArray(changes.savedPrompts)) {
    saveSavedPromptsToRelationalDatabase(database, changes.savedPrompts, now);
  }

  const { move, upsert } = workspaceRowWriters(database, now);
  for (const row of Array.isArray(changes.upsertRows)
    ? changes.upsertRows
    : []) {
    if (isWorkspaceRow(row)) upsert(row);
  }
  for (const row of Array.isArray(changes.moveRows) ? changes.moveRows : []) {
    if (isWorkspaceRow(row)) move(row);
  }

  const remove = database.prepare(
    "DELETE FROM workspace_projects WHERE host_id = ? AND project_id = ?",
  );
  for (const row of Array.isArray(changes.removeRows)
    ? changes.removeRows
    : []) {
    if (
      isRecord(row) &&
      typeof row.hostId === "string" &&
      typeof row.projectId === "string"
    ) {
      remove.run(row.hostId, row.projectId);
    }
  }
  return true;
}

/**
 * The client's workspace: the top-level state from config, saved prompts,
 * and every workspace row (of every host). The renderer merges it with each
 * host's catalog (codec mergeWorkspaceAndCatalog).
 */
function loadWorkspaceFromRelationalDatabase(database) {
  const workspaceProjects = database
    .prepare(
      `
        SELECT *
        FROM workspace_projects
        ORDER BY host_id, status = 'closed', sort_order
      `,
    )
    .all()
    .map((row) => ({
      hostId: row.host_id,
      lastUsedAt: row.last_used_at,
      projectId: row.project_id,
      snapshot: parseJson(row.snapshot, {}),
      sortOrder: row.sort_order,
      status: row.status === "closed" ? "closed" : "open",
      ui: parseJson(row.ui, {}),
    }));

  return {
    ...stateFromConfig(readConfig(database)),
    savedPrompts: loadSavedPromptsFromRelationalDatabase(database),
    workspaceProjects,
  };
}

// Filter raw rows before the codec normalizes paths or deduplicates IDs.
// An ambiguous transcript stays in the original blob, never in a local chat.
export function localLegacyState(raw) {
  const rows = (value) => (Array.isArray(value) ? value.filter(isRecord) : []);
  const key = (value) => (typeof value === "string" ? value.trim() : null);
  const local = (row) =>
    row.hostId == null ||
    (typeof row.hostId === "string" && ["", "local"].includes(key(row.hostId)));
  const projects = rows(raw.projects),
    closed = rows(raw.closedProjects);
  const foreign = new Set(
    [...projects, ...closed].filter((p) => !local(p)).map((p) => key(p.id)),
  );
  const chats = rows(raw.chats);
  const unrelated = new Set(
    chats
      .filter((c) => !local(c) || foreign.has(key(c.projectId)))
      .map((c) => key(c.id)),
  );
  const keepMap = (map) =>
    Object.fromEntries(
      Object.entries(isRecord(map) ? map : {}).filter(
        ([id]) => !foreign.has(key(id)),
      ),
    );
  return {
    ...raw,
    projects: projects.filter(local),
    closedProjects: closed.filter(local),
    chats: chats.filter((c) => !unrelated.has(key(c.id))),
    browserTabsByProject: keepMap(raw.browserTabsByProject),
    activeBrowserTabIdByProject: keepMap(raw.activeBrowserTabIdByProject),
    activeProjectId: foreign.has(key(raw.activeProjectId))
      ? null
      : raw.activeProjectId,
    messagesByChatId: Object.fromEntries(
      Object.entries(
        isRecord(raw.messagesByChatId) ? raw.messagesByChatId : {},
      ).filter(([id]) => !unrelated.has(key(id))),
    ),
  };
}

function importLegacyState(database, legacyState) {
  // The pre-relational blob goes through the codec like any other input,
  // then splits: its projects, chats and transcripts become the local
  // host's catalog, the rest this client's workspace. It may predate saved
  // prompts; a state that lacks them leaves the table alone.
  const encoded = encodePersistedState(
    decodePersistedState(localLegacyState(legacyState)),
  );
  const { writes } = CATALOG_WRITE_SET;
  runInTransaction(database, () => {
    writes["catalog-changes"].run(database, {
      chats: encoded.chats,
      projects: [...encoded.projects, ...encoded.closedProjects],
    });
    for (const [chatId, messages] of Object.entries(encoded.messagesByChatId)) {
      writes.transcript.run(database, { chatId, messages });
    }
    saveWorkspaceChanges(database, {
      config: stateToConfig(encoded),
      ...(Array.isArray(legacyState.savedPrompts)
        ? { savedPrompts: encoded.savedPrompts }
        : {}),
      upsertRows: workspaceRowsOf(encoded),
    });
    writeConfigValue(database, { key: "desktop.legacyImported", value: true });
  });
}

/**
 * Writes one config value, as is (JSON), outside any other change.
 * The `config` write (workspaceWriteSet).
 */
export function writeConfigValue(database, { key, value } = {}) {
  if (typeof key !== "string" || !key.trim()) {
    return false;
  }
  writeConfig(database, key, value, new Date().toISOString());
  return true;
}

/**
 * Config values, read on a connection of their own that never writes or
 * migrates: Electron main's reads, which must not wait on the writer or
 * run a migration on the thread that serves the window. Missing keys are
 * absent; so is everything before the writer has created the database.
 * @param {string[]} keys
 * @returns {Record<string, unknown>}
 */
function readConfigValues(keys, { databasePath } = {}) {
  const resolvedDatabasePath = databasePath ?? resolveStateDatabasePath();
  if (!existsSync(resolvedDatabasePath)) {
    return {};
  }

  const database = openStateReader(resolvedDatabasePath);
  try {
    if (!tableExists(database, "config")) {
      return {};
    }
    const read = database.prepare(
      "SELECT value FROM config WHERE key = ? LIMIT 1",
    );
    const values = {};
    for (const key of keys) {
      const row = read.get(key);
      if (row) values[key] = parseJson(row.value, null);
    }
    return values;
  } finally {
    database.close();
  }
}

/**
 * The install id, and whether it was just made. A new one is not saved
 * here: the caller saves it (`installIdConfigValue`) through the writer.
 * @returns {{ installId: string, created: boolean }}
 */
export function readOrCreatePersistedInstallId({ databasePath } = {}) {
  const existingInstallId = readConfigValues([INSTALL_ID_CONFIG_KEY], {
    databasePath,
  })[INSTALL_ID_CONFIG_KEY];
  if (isUuidV4(existingInstallId)) {
    return { created: false, installId: existingInstallId.toLowerCase() };
  }

  return { created: true, installId: randomUUID() };
}

/** The config write that saves an install id. */
export const installIdConfigValue = (installId) => ({
  key: INSTALL_ID_CONFIG_KEY,
  value: installId,
});

// Upgrade an External-first desktop without starting Local or opening its
// workspace for writes.
export function readLocalPreferences(databasePath) {
  if (!existsSync(databasePath)) return null;
  const database = openStateReader(databasePath);
  try {
    if (!tableExists(database, "config")) return null;
    return {
      ...stateFromConfig(readConfig(database)),
      savedPrompts: loadSavedPromptsFromRelationalDatabase(database),
    };
  } finally {
    database.close();
  }
}

/** Legacy theme preferences for desktops without a profile theme. */
export function loadPersistedThemePreference({ databasePath } = {}) {
  const preferences = readConfigValues([THEME_PREFERENCES_CONFIG_KEY], {
    databasePath,
  })[THEME_PREFERENCES_CONFIG_KEY];
  return isRecord(preferences) ? preferences : null;
}

/**
 * The desktop's write set: its workspace's changes and config values, and
 * the workspace load a reloaded window makes on the writing connection.
 * @type {import("@dream/host/storage").StateWriteSet}
 */
export const workspaceWriteSet = Object.freeze({
  writes: {
    /** What changed in a client's workspace (saveWorkspaceChanges). */
    "workspace-changes": { run: saveWorkspaceChanges },
    /** One config value, `{ key, value }`, such as the install id. */
    config: { run: writeConfigValue },
  },
  reads: {
    /** The workspace as stored (loadWorkspaceFromRelationalDatabase). */
    workspace: (database) => loadWorkspaceFromRelationalDatabase(database),
  },
});

/** The desktop's save worker, which serves its write set and the Host's. */
export const WORKSPACE_SAVE_WORKER = new URL(
  "./workspace-save-worker.js",
  import.meta.url,
);

/**
 * The one writer of the workspace at `databasePath`. While the workspace
 * shares the Host's state database (`withCatalog`), the same queue takes
 * the Host's writes too, so that file still has one writer.
 * @param {{ databasePath: string, withCatalog?: boolean }} options
 */
export const createWorkspaceSaveQueue = ({
  databasePath,
  withCatalog = false,
}) =>
  createStateSaveQueue({
    databasePath,
    migrationsFolder: STATE_MIGRATIONS_FOLDER,
    worker: WORKSPACE_SAVE_WORKER,
    writeSets: withCatalog
      ? [workspaceWriteSet, CATALOG_WRITE_SET]
      : [workspaceWriteSet],
  });

/**
 * This thread's writing connection to a workspace (or state) database,
 * opened and migrated the first time.
 * @param {string} databasePath
 */
export const openWorkspaceDatabase = (databasePath) =>
  openStateDatabase(databasePath, {
    migrationsFolder: STATE_MIGRATIONS_FOLDER,
  });

export const closeWorkspaceDatabase = closeStateDatabase;

/** The workspace at `databasePath`, read on this thread. */
export const loadPersistedState = ({ databasePath }) =>
  loadWorkspaceFromRelationalDatabase(openWorkspaceDatabase(databasePath));

/**
 * Runs one of the workspace's writes on this thread, in a transaction of its
 * own: for tests and tools that have no save queue.
 */
export const writeWorkspace = (name, payload, { databasePath }) => {
  const write = workspaceWriteSet.writes[name];
  if (!write) throw new Error(`Unknown workspace write: ${String(name)}`);
  return runStateWrite(openWorkspaceDatabase(databasePath), write, payload);
};

/**
 * Imports a pre-relational state blob from the state database at
 * `databasePath`, once: its projects, chats and transcripts into the Host's
 * catalog (the Host's own writes), the rest into the workspace tables there,
 * from which the workspace moves out as any other
 * (workspace-database.js). The desktop calls it at startup, before any
 * writer opens the file. It decides on a read-only look, and opens the file
 * to write only when there is something to import, holding the file's State
 * lock meanwhile; a file a Host holds is left to that Host. Answers whether
 * it imported anything.
 * @param {string} databasePath
 */
export function importLegacyStateDatabase(databasePath) {
  if (!existsSync(databasePath) || !pendingLegacyImport(databasePath)) {
    return false;
  }

  let releaseLock;
  try {
    releaseLock = acquireStateLock(databasePath, { kind: "desktop" });
  } catch (error) {
    if (error instanceof StateLockedError)
      throw new Error("Stop the Host before importing this legacy workspace.", {
        cause: error,
      });
    throw error;
  }
  try {
    // Again, now that nothing else can write it, and before opening it
    // migrates the file.
    const pending = pendingLegacyImport(databasePath);
    if (!pending) return false;
    const backupPath = `${databasePath}.before-import-${randomUUID()}.db`;
    const original = new DatabaseSync(databasePath, { readOnly: true });
    try {
      original.prepare("VACUUM INTO ?").run(backupPath);
    } finally {
      original.close();
    }
    const database = openWorkspaceDatabase(databasePath);
    try {
      importLegacyState(database, pending.legacyState);
      return true;
    } finally {
      closeStateDatabase();
    }
  } finally {
    releaseLock();
  }
}

/**
 * The pre-relational blob in the file, when it has one not imported yet;
 * read without writing.
 */
function pendingLegacyImport(databasePath) {
  const probe = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const legacyState = loadLegacyAppState(probe);
    if (!stateHasChats(legacyState)) return null;
    return shouldImportLegacyState(
      probe,
      legacyState,
      hasRelationalState(probe),
    )
      ? { legacyState }
      : null;
  } finally {
    probe.close();
  }
}
