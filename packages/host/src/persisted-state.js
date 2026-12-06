// The Host's state database: where it is, the migrations every state
// database is brought up to, and this thread's connection to it, through
// the storage engine (storage/database.js). What its catalog holds is
// host/catalog-store.js; what writes it, host/state-writes.js.
//
// The migrations are one set for every state database, the Host's and a
// desktop's workspace alike (`STATE_MIGRATIONS_FOLDER`); each file uses
// only its own tables.

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadCatalog,
  loadChatMessages,
  searchChatMessages,
} from "./host/catalog-store.js";
import { requireHostDataDirectory } from "./host/host-paths.js";
import { closeStateDatabase, openStateDatabase } from "./storage/database.js";

/* global __DREAM_HOST_VERSION__ */
const STATE_DB_FILENAME = "dream.db";
const STATE_DB_PATH_ENV_VAR = "DREAM_DB_PATH";

/**
 * The migrations of every state database: beside this module, in a
 * checkout and in a runtime alike (scripts/build-runtime.mjs copies them
 * beside the bundle).
 */
export const STATE_MIGRATIONS_FOLDER = fileURLToPath(
  new URL("./drizzle/", import.meta.url),
);

// A relative database path is taken from the checkout's root, or the
// runtime's folder.
const pathRoot = fileURLToPath(
  new URL(
    typeof __DREAM_HOST_VERSION__ === "string" ? "../" : "../../../",
    import.meta.url,
  ),
);

function resolveConfiguredStateDatabasePath(configuredPath) {
  const normalizedPath =
    typeof configuredPath === "string" ? configuredPath.trim() : "";
  if (!normalizedPath) {
    return null;
  }

  if (path.isAbsolute(normalizedPath)) {
    return path.resolve(normalizedPath);
  }

  return path.resolve(pathRoot, normalizedPath);
}

/**
 * The state database: `DREAM_DB_PATH`, or `dream.db` in the host data
 * directory.
 */
export function resolveStateDatabasePath() {
  const configuredPath = resolveConfiguredStateDatabasePath(
    process.env[STATE_DB_PATH_ENV_VAR],
  );
  if (configuredPath) {
    return configuredPath;
  }

  // Workers must set DREAM_DB_PATH (the save worker always does): the host
  // data directory is configured per thread, so this branch never runs there.
  return path.join(requireHostDataDirectory(), STATE_DB_FILENAME);
}

/**
 * This thread's writing connection to a state database (the Host's when no
 * path is given), opened and migrated the first time.
 */
export function getPersistedStateDatabase({ databasePath } = {}) {
  return openStateDatabase(
    resolveConfiguredStateDatabasePath(databasePath) ??
      resolveStateDatabasePath(),
    { migrationsFolder: STATE_MIGRATIONS_FOLDER },
  );
}

export const closePersistedStateDatabase = closeStateDatabase;

/** The host catalog: every project and chat, raw. */
export function loadPersistedCatalog({ databasePath } = {}) {
  return loadCatalog(getPersistedStateDatabase({ databasePath }));
}

export function loadPersistedChatMessages(chatId, { databasePath } = {}) {
  return loadChatMessages(getPersistedStateDatabase({ databasePath }), chatId);
}

/** The chats whose transcript says `query`; see host/catalog-store.js. */
export function searchPersistedChatMessages(
  query,
  { databasePath, limit } = {},
) {
  return searchChatMessages(
    getPersistedStateDatabase({ databasePath }),
    query,
    {
      limit,
    },
  );
}
