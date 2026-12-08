// @ts-check
// Persistent SQLite store for @dream/relay: single-owner machine directory and
// revocable browser unlock sessions bound to the active relay key digest.
// Raw tokens are never stored; only SHA-256 verifiers are written.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const BROWSER_SESSION_TTL_MS = 90 * 24 * 60 * 60_000;

export const sha256Hex = (/** @type {string} */ value) =>
  createHash("sha256").update(value).digest("hex");

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   platform: string,
 *   publicKey: string,
 *   fingerprint: string,
 *   version: string | null,
 *   lastSeenAt: string,
 *   createdAt: string,
 * }} RelayMachineRecord
 */

/**
 * Migrates a legacy multi-tenant `relay.db` (which had `users`, `sessions`,
 * `device_codes`, and `machines.user_id`) to the single-owner schema.
 * Backs up file-backed databases first and refuses to silently merge multiple
 * tenants unless `allowLegacyMerge` is explicitly enabled.
 * @param {DatabaseSync} db
 * @param {string} dbPath
 * @param {{ allowLegacyMerge?: boolean }} options
 */
function migrateLegacyMultiTenantSchema(db, dbPath, { allowLegacyMerge }) {
  const columns = db
    .prepare("PRAGMA table_info(machines)")
    .all()
    .map((col) => String(col.name));
  const hasLegacyMachines = columns.includes("user_id");
  const hasLegacyTables = Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'sessions', 'device_codes') LIMIT 1",
      )
      .get(),
  );
  if (!hasLegacyMachines && !hasLegacyTables) return;

  const hasUsersTable = Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'",
      )
      .get(),
  );
  const userCount = hasUsersTable
    ? Number(
        db.prepare("SELECT COUNT(*) AS count FROM users").get()?.count ?? 0,
      )
    : 0;
  const machineCount = hasLegacyMachines
    ? Number(
        db.prepare("SELECT COUNT(*) AS count FROM machines").get()?.count ?? 0,
      )
    : 0;

  if (userCount > 1 && !allowLegacyMerge) {
    throw new Error(
      `Refusing to migrate multi-user relay database (${userCount} users, ${machineCount} machines) into single-owner mode automatically. Back up ${dbPath} and start with DREAM_RELAY_ALLOW_LEGACY_MERGE=1 if you intentionally want to keep all machines under one key.`,
    );
  }

  if (dbPath !== ":memory:" && existsSync(dbPath)) {
    const backupPath = `${dbPath}.bak-${Date.now()}`;
    copyFileSync(dbPath, backupPath);
    console.warn(
      `Migrating legacy relay database (${userCount} users, ${machineCount} machines). Backup saved to ${backupPath}.`,
    );
  }

  db.exec("PRAGMA foreign_keys = OFF; BEGIN;");
  try {
    if (hasLegacyMachines) {
      db.exec(`
        CREATE TABLE machines_v2 (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          platform TEXT NOT NULL,
          public_key TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          version TEXT,
          token_hash TEXT NOT NULL UNIQUE,
          last_seen_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO machines_v2 (
          id, name, platform, public_key, fingerprint,
          version, token_hash, last_seen_at, created_at
        )
        SELECT id, name, platform, public_key, fingerprint,
               version, token_hash, last_seen_at, created_at
        FROM machines;
        DROP TABLE machines;
        ALTER TABLE machines_v2 RENAME TO machines;
      `);
    }
    db.exec(`
      DROP TABLE IF EXISTS device_codes;
      DROP TABLE IF EXISTS sessions;
      DROP TABLE IF EXISTS users;
    `);
    db.exec("COMMIT;");
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Preserve the original migration error.
    }
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON;");
  }
}

/**
 * Opens or creates the relay SQLite database (`:memory:` supported for tests).
 * @param {string} dbPath
 * @param {{ keyHash: string, allowLegacyMerge?: boolean }} options
 */
export function createRelayStore(
  dbPath,
  { keyHash, allowLegacyMerge = false },
) {
  if (dbPath !== ":memory:") {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    migrateLegacyMultiTenantSchema(db, dbPath, { allowLegacyMerge });
    db.exec(`
      CREATE TABLE IF NOT EXISTS browser_sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        key_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS machines (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        platform TEXT NOT NULL,
        public_key TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        version TEXT,
        token_hash TEXT NOT NULL UNIQUE,
        last_seen_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    // Invalidate any browser sessions created under a previous relay key.
    db.prepare("DELETE FROM browser_sessions WHERE key_hash != ?").run(keyHash);
  } catch (error) {
    try {
      db.close();
    } catch {
      // Preserve initialization error.
    }
    throw error;
  }

  const nowIso = () => new Date().toISOString();

  /** @param {any} row @returns {RelayMachineRecord} */
  const toMachine = (row) => ({
    id: String(row.id),
    name: String(row.name),
    platform: String(row.platform),
    publicKey: String(row.public_key),
    fingerprint: String(row.fingerprint),
    version: typeof row.version === "string" ? row.version : null,
    lastSeenAt: String(row.last_seen_at),
    createdAt: String(row.created_at),
  });

  return {
    close() {
      db.close();
    },

    /** Mints a revocable browser unlock session token bound to `keyHash`. */
    createBrowserSession() {
      const now = nowIso();
      db.prepare("DELETE FROM browser_sessions WHERE expires_at <= ?").run(now);
      const id = `bsess_${randomUUID()}`;
      const token = `drs_${randomBytes(32).toString("base64url")}`;
      const expiresAt = new Date(
        Date.now() + BROWSER_SESSION_TTL_MS,
      ).toISOString();
      db.prepare(
        `INSERT INTO browser_sessions (id, token_hash, key_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(id, sha256Hex(token), keyHash, expiresAt, now);
      return { id, token, expiresAt };
    },

    /**
     * Verifies a browser unlock cookie token against the active relay key hash.
     * @param {string | null | undefined} token
     * @returns {{ sessionId: string } | null}
     */
    verifyBrowserSession(token) {
      if (!token || typeof token !== "string") return null;
      const row = db
        .prepare(
          "SELECT id, key_hash, expires_at FROM browser_sessions WHERE token_hash = ?",
        )
        .get(sha256Hex(token));
      if (!row) return null;
      if (
        String(row.key_hash) !== keyHash ||
        Date.parse(String(row.expires_at)) <= Date.now()
      ) {
        db.prepare("DELETE FROM browser_sessions WHERE id = ?").run(row.id);
        return null;
      }
      return { sessionId: String(row.id) };
    },

    /** @param {string | null | undefined} token */
    revokeBrowserSession(token) {
      if (!token || typeof token !== "string") return;
      db.prepare("DELETE FROM browser_sessions WHERE token_hash = ?").run(
        sha256Hex(token),
      );
    },

    /**
     * Registers or updates a machine on this relay and mints a per-machine
     * token used by `dream-host` for its persistent outbound relay socket.
     * @param {{
     *   machineId: string,
     *   name: string,
     *   platform: string,
     *   publicKey: string,
     *   fingerprint: string,
     *   version?: string | null,
     * }} input
     */
    registerMachine({
      machineId,
      name,
      platform,
      publicKey,
      fingerprint,
      version = null,
    }) {
      const existing = db
        .prepare("SELECT id FROM machines WHERE id = ?")
        .get(machineId);
      const machineToken = `drm_${randomBytes(32).toString("base64url")}`;
      const now = nowIso();
      if (existing) {
        db.prepare(
          `UPDATE machines
           SET name = ?, platform = ?, public_key = ?, fingerprint = ?,
               version = ?, token_hash = ?, last_seen_at = ?
           WHERE id = ?`,
        ).run(
          name.slice(0, 80),
          platform.slice(0, 40),
          publicKey,
          fingerprint,
          version,
          sha256Hex(machineToken),
          now,
          machineId,
        );
      } else {
        db.prepare(
          `INSERT INTO machines (
             id, name, platform, public_key, fingerprint,
             version, token_hash, last_seen_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          machineId,
          name.slice(0, 80),
          platform.slice(0, 40),
          publicKey,
          fingerprint,
          version,
          sha256Hex(machineToken),
          now,
          now,
        );
      }
      const saved = db
        .prepare("SELECT * FROM machines WHERE id = ?")
        .get(machineId);
      return { machine: toMachine(saved), machineToken };
    },

    /**
     * Authenticates a host's outbound relay socket using its machine token.
     * @param {string | null | undefined} token
     * @returns {RelayMachineRecord | null}
     */
    verifyMachineToken(token) {
      if (!token || typeof token !== "string") return null;
      const row = db
        .prepare("SELECT * FROM machines WHERE token_hash = ?")
        .get(sha256Hex(token));
      return row ? toMachine(row) : null;
    },

    /** @param {string} machineId */
    touchMachine(machineId) {
      const now = nowIso();
      db.prepare("UPDATE machines SET last_seen_at = ? WHERE id = ?").run(
        now,
        machineId,
      );
      return now;
    },

    /** Lists all machines registered on this relay. */
    listMachines() {
      const rows = db
        .prepare("SELECT * FROM machines ORDER BY created_at ASC")
        .all();
      return rows.map(toMachine);
    },

    /** @param {string} machineId */
    getMachine(machineId) {
      const row = db
        .prepare("SELECT * FROM machines WHERE id = ?")
        .get(machineId);
      return row ? toMachine(row) : null;
    },

    /** @param {string} machineId @param {string} name */
    renameMachine(machineId, name) {
      const result = db
        .prepare("UPDATE machines SET name = ? WHERE id = ?")
        .run(name.slice(0, 80), machineId);
      if (result.changes === 0) return null;
      return this.getMachine(machineId);
    },

    /** @param {string} machineId */
    deleteMachine(machineId) {
      const result = db
        .prepare("DELETE FROM machines WHERE id = ?")
        .run(machineId);
      return result.changes > 0;
    },
  };
}
