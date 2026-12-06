// Opening a state database, for the storage engine: one connection per
// thread that writes (and the first to open a file, so the one that
// migrates it), and connections that only read.
//
// The engine knows no table of its own. A database is migrated from the
// migration folder its opener names (drizzle's SQL files, with Dream's
// `-- dream:ensure-column` directive), and the migrations' bookkeeping is
// all it writes: `__drizzle_migrations`, and the schema version in
// `schema_migrations`, which the first migration creates. What the tables
// hold is the business of whoever registers the writes and reads
// (save-queue.js, read-pool.js).

import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";

const RELATIONAL_SCHEMA_VERSION = 2;
const BUSY_TIMEOUT_MS = 5000;
// The WAL is truncated back to this after a checkpoint; a long turn's
// transcript saves would otherwise leave it at its high-water mark.
const JOURNAL_SIZE_LIMIT_BYTES = 32 * 1024 * 1024;

/** This thread's writing connection, and the file it is to. */
let stateDatabase = null;
let stateDatabasePath = null;

/** Whether `database` has a table named `tableName`. */
export function tableExists(database, tableName) {
  const row = database
    .prepare(
      `
        SELECT name
        FROM sqlite_master
        WHERE type = 'table' AND name = ?
        LIMIT 1
      `,
    )
    .get(tableName);

  return typeof row?.name === "string";
}

/** Runs `callback` in a transaction of its own: all of it, or none. */
export function runInTransaction(database, callback) {
  database.exec("BEGIN IMMEDIATE");

  try {
    const result = callback();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function ensureTableColumn(database, tableName, columnName, columnDefinition) {
  const rows = database.prepare(`PRAGMA table_info(${tableName})`).all();
  const hasColumn = rows.some((row) => row?.name === columnName);
  if (hasColumn) {
    return;
  }

  database.exec(
    `ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`,
  );
}

function getMigrationDirective(statement) {
  const lines = statement
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const directiveLine = lines.find((line) =>
    line.startsWith("-- dream:ensure-column "),
  );

  if (!directiveLine) {
    return null;
  }

  const [, , tableName, columnName, ...definitionParts] =
    directiveLine.split(/\s+/);
  const columnDefinition = definitionParts.join(" ").trim();

  if (!tableName || !columnName || !columnDefinition) {
    throw new Error(`Invalid dream migration directive: ${directiveLine}`);
  }

  return {
    columnDefinition,
    columnName,
    tableName,
  };
}

function stripMigrationDirectives(statement) {
  return statement
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("-- dream:"))
    .join("\n")
    .trim();
}

function runMigrations(database, migrationsFolder) {
  const migrations = readMigrationFiles({ migrationsFolder });

  database.exec(`
    CREATE TABLE IF NOT EXISTS __drizzle_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash TEXT NOT NULL,
      created_at NUMERIC
    );
  `);

  // The last migration is read inside the write transaction, so a second
  // connection opening the file at the same moment waits for this one and
  // then finds nothing left to apply.
  database.exec("BEGIN IMMEDIATE");

  try {
    const lastMigration = database
      .prepare(
        `
          SELECT id, hash, created_at
          FROM __drizzle_migrations
          ORDER BY created_at DESC
          LIMIT 1
        `,
      )
      .get();
    const lastMigrationTimestamp = Number(lastMigration?.created_at ?? 0);

    for (const migration of migrations) {
      if (lastMigrationTimestamp >= migration.folderMillis) {
        continue;
      }

      for (const rawStatement of migration.sql) {
        const statement = rawStatement.trim();
        if (!statement) {
          continue;
        }

        const directive = getMigrationDirective(statement);
        if (directive) {
          ensureTableColumn(
            database,
            directive.tableName,
            directive.columnName,
            directive.columnDefinition,
          );
        }

        const sqlStatement = stripMigrationDirectives(statement);
        if (sqlStatement) {
          database.exec(sqlStatement);
        }
      }

      database
        .prepare(
          `
            INSERT INTO __drizzle_migrations (hash, created_at)
            VALUES (?, ?)
          `,
        )
        .run(migration.hash, migration.folderMillis);
    }

    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

/**
 * This thread's writing connection to `databasePath`, opened and migrated
 * from `migrationsFolder` the first time; opening another file closes the
 * one before.
 * @param {string} databasePath
 * @param {{ migrationsFolder: string }} options
 * @returns {DatabaseSync}
 */
export function openStateDatabase(databasePath, { migrationsFolder }) {
  if (typeof databasePath !== "string" || !databasePath.trim()) {
    throw new Error("A state database needs its path.");
  }
  if (typeof migrationsFolder !== "string" || !migrationsFolder) {
    throw new Error("A state database needs its migrations folder.");
  }
  const resolvedDatabasePath = path.resolve(databasePath);

  if (stateDatabase && stateDatabasePath === resolvedDatabasePath) {
    return stateDatabase;
  }

  closeStateDatabase();

  mkdirSync(path.dirname(resolvedDatabasePath), { recursive: true });
  const database = new DatabaseSync(resolvedDatabasePath);
  // NORMAL is durable in WAL mode except across a power loss, where the
  // last commits may roll back; the database stays consistent either way.
  database.exec(`
    PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA journal_size_limit = ${JOURNAL_SIZE_LIMIT_BYTES};
    PRAGMA cache_size = -16384;
    PRAGMA temp_store = MEMORY;
  `);
  runMigrations(database, migrationsFolder);

  // The stamp older builds read, on a file whose migrations keep one.
  if (tableExists(database, "schema_migrations")) {
    database
      .prepare(
        `
        INSERT INTO schema_migrations (version, applied_at)
        VALUES (?, ?)
        ON CONFLICT(version) DO NOTHING
      `,
      )
      .run(RELATIONAL_SCHEMA_VERSION, new Date().toISOString());
  }
  stateDatabase = database;
  stateDatabasePath = resolvedDatabasePath;
  return database;
}

/**
 * A connection that only reads, for a reader thread (read-pool.js) or a
 * read that must not wait on the writer. It neither migrates nor creates
 * the file: the writer has opened it first. In WAL mode it reads beside the
 * writer without waiting for it, each read seeing the last commit before it
 * began.
 * @param {string} databasePath
 */
export function openStateReader(databasePath) {
  if (typeof databasePath !== "string" || !databasePath.trim()) {
    throw new Error("A state reader needs the database path.");
  }
  const database = new DatabaseSync(path.resolve(databasePath));
  database.exec(`
    PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};
    PRAGMA query_only = ON;
    PRAGMA cache_size = -8192;
    PRAGMA temp_store = MEMORY;
  `);
  return database;
}

/** Closes this thread's writing connection, if it has one. */
export function closeStateDatabase() {
  if (!stateDatabase) {
    return;
  }

  try {
    stateDatabase.exec("PRAGMA optimize;");
  } catch {
    // Closing should still proceed if the database is read-only or busy.
  }
  stateDatabase.close();
  stateDatabase = null;
  stateDatabasePath = null;
}
