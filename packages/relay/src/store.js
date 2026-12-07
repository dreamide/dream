// @ts-check
// Persistent SQLite store for @dream/relay: users, auth sessions, device
// login codes, and registered machines. Raw tokens and passwords are never
// stored; only salted scrypt hashes and SHA-256 verifiers are written.

import {
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SESSION_TTL_MS = 90 * 24 * 60 * 60_000;
const DEVICE_CODE_TTL_MS = 10 * 60_000;
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

const sha256Hex = (/** @type {string} */ value) =>
  createHash("sha256").update(value).digest("hex");

const hashPassword = (/** @type {string} */ password) => {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
};

const verifyPassword = (
  /** @type {string} */ password,
  /** @type {string} */ stored,
) => {
  const [scheme, salt, expectedHex] = stored.split(":");
  if (scheme !== "scrypt" || !salt || !expectedHex) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  return (
    derived.length === expected.length && timingSafeEqual(derived, expected)
  );
};

const makeUserCode = () => {
  const bytes = randomBytes(6);
  const raw = [...bytes]
    .map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length])
    .join("");
  return `${raw.slice(0, 3)}-${raw.slice(3)}`;
};

const normalizeUserCode = (/** @type {string} */ value) =>
  value.toUpperCase().replace(/[^A-Z0-9]/g, "");

const normalizeEmail = (/** @type {string} */ email) =>
  email.trim().toLowerCase();

/**
 * @typedef {{
 *   id: string,
 *   email: string,
 *   name: string,
 *   createdAt: string,
 * }} RelayUser
 */

/**
 * @typedef {{
 *   id: string,
 *   userId: string,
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
 * Opens or creates the relay SQLite database (`:memory:` supported for tests).
 * @param {string} dbPath
 */
export function createRelayStore(dbPath) {
  if (dbPath !== ":memory:") {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS device_codes (
      device_code_hash TEXT PRIMARY KEY,
      user_code TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      approved_token TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS machines (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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

  const nowIso = () => new Date().toISOString();

  /** @param {any} row @returns {RelayUser} */
  const toUser = (row) => ({
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    createdAt: String(row.created_at),
  });

  /** @param {any} row @returns {RelayMachineRecord} */
  const toMachine = (row) => ({
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    platform: String(row.platform),
    publicKey: String(row.public_key),
    fingerprint: String(row.fingerprint),
    version: typeof row.version === "string" ? row.version : null,
    lastSeenAt: String(row.last_seen_at),
    createdAt: String(row.created_at),
  });

  const createSession = (
    /** @type {string} */ userId,
    /** @type {string} */ label = "Web browser",
  ) => {
    const id = `rsess_${randomUUID()}`;
    const rawToken = `drt_${randomBytes(32).toString("base64url")}`;
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    db.prepare(
      `INSERT INTO sessions (id, user_id, token_hash, label, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      sha256Hex(rawToken),
      label.slice(0, 80),
      expiresAt,
      createdAt,
    );
    return { id, token: rawToken, expiresAt };
  };

  return {
    close() {
      db.close();
    },

    /**
     * Registers a new account and starts a session.
     * @param {{ email: string, password: string, name?: string, label?: string }} input
     */
    registerUser({ email, password, name, label }) {
      const normalized = normalizeEmail(email);
      const existing = db
        .prepare("SELECT id FROM users WHERE email = ?")
        .get(normalized);
      if (existing) {
        return {
          error: "An account with that email already exists.",
          status: 409,
        };
      }
      const id = `usr_${randomUUID()}`;
      const displayName = (
        name?.trim() ||
        normalized.split("@")[0] ||
        "User"
      ).slice(0, 80);
      const createdAt = nowIso();
      db.prepare(
        `INSERT INTO users (id, email, name, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(id, normalized, displayName, hashPassword(password), createdAt);
      const user = { id, email: normalized, name: displayName, createdAt };
      const session = createSession(id, label);
      return { user, session };
    },

    /**
     * Authenticates an existing account and starts a session.
     * @param {{ email: string, password: string, label?: string }} input
     */
    authenticateUser({ email, password, label }) {
      const normalized = normalizeEmail(email);
      const row = db
        .prepare("SELECT * FROM users WHERE email = ?")
        .get(normalized);
      if (!row || !verifyPassword(password, String(row.password_hash))) {
        return { error: "Invalid email or password.", status: 401 };
      }
      const user = toUser(row);
      const session = createSession(user.id, label);
      return { user, session };
    },

    /**
     * Resolves a bearer/cookie session token to its user.
     * @param {string | null | undefined} token
     * @returns {{ user: RelayUser, sessionId: string } | null}
     */
    verifySession(token) {
      if (!token || typeof token !== "string") return null;
      const row = db
        .prepare(
          `SELECT s.id AS session_id, s.expires_at, u.*
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ?`,
        )
        .get(sha256Hex(token));
      if (!row) return null;
      if (Date.parse(String(row.expires_at)) <= Date.now()) {
        db.prepare("DELETE FROM sessions WHERE id = ?").run(row.session_id);
        return null;
      }
      return { user: toUser(row), sessionId: String(row.session_id) };
    },

    /** @param {string} token */
    revokeSession(token) {
      if (!token) return;
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(
        sha256Hex(token),
      );
    },

    /**
     * Starts a device-code authorization flow for Desktop or `dream-host login`.
     * @param {{ label?: string }} [options]
     */
    startDeviceLogin({ label = "Dream Desktop" } = {}) {
      db.prepare("DELETE FROM device_codes WHERE expires_at <= ?").run(
        nowIso(),
      );
      const deviceCode = randomBytes(24).toString("base64url");
      let userCode = makeUserCode();
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const clash = db
          .prepare("SELECT 1 FROM device_codes WHERE user_code = ?")
          .get(normalizeUserCode(userCode));
        if (!clash) break;
        userCode = makeUserCode();
      }
      const createdAt = nowIso();
      const expiresAt = new Date(Date.now() + DEVICE_CODE_TTL_MS).toISOString();
      db.prepare(
        `INSERT INTO device_codes (device_code_hash, user_code, label, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        sha256Hex(deviceCode),
        normalizeUserCode(userCode),
        label.slice(0, 80),
        expiresAt,
        createdAt,
      );
      return { deviceCode, userCode, expiresAt };
    },

    /**
     * Approves a pending device login on behalf of an authenticated user.
     * @param {string} userId
     * @param {string} userCode
     */
    approveDeviceLogin(userId, userCode) {
      const normalized = normalizeUserCode(userCode);
      const row = db
        .prepare("SELECT * FROM device_codes WHERE user_code = ?")
        .get(normalized);
      if (!row || Date.parse(String(row.expires_at)) <= Date.now()) {
        return { error: "Code is invalid or expired.", status: 404 };
      }
      if (row.approved_token) {
        return { error: "Code has already been used.", status: 409 };
      }
      const session = createSession(userId, String(row.label));
      db.prepare(
        `UPDATE device_codes SET user_id = ?, approved_token = ?
         WHERE device_code_hash = ?`,
      ).run(userId, session.token, row.device_code_hash);
      return { ok: true, label: String(row.label) };
    },

    /**
     * Polls a device login from Desktop / CLI; consumes token once approved.
     * @param {string} deviceCode
     */
    pollDeviceLogin(deviceCode) {
      const hash = sha256Hex(deviceCode);
      const row = db
        .prepare("SELECT * FROM device_codes WHERE device_code_hash = ?")
        .get(hash);
      if (!row) return { status: "expired" };
      if (Date.parse(String(row.expires_at)) <= Date.now()) {
        db.prepare("DELETE FROM device_codes WHERE device_code_hash = ?").run(
          hash,
        );
        return { status: "expired" };
      }
      if (!row.approved_token || !row.user_id) {
        return { status: "pending" };
      }
      const userRow = db
        .prepare("SELECT * FROM users WHERE id = ?")
        .get(row.user_id);
      db.prepare("DELETE FROM device_codes WHERE device_code_hash = ?").run(
        hash,
      );
      if (!userRow) return { status: "expired" };
      return {
        status: "approved",
        token: String(row.approved_token),
        user: toUser(userRow),
      };
    },

    /**
     * Registers or updates a machine owned by `userId`. Mints a machine token
     * used by `dream-host` for its persistent outbound relay socket.
     * @param {{
     *   userId: string,
     *   machineId: string,
     *   name: string,
     *   platform: string,
     *   publicKey: string,
     *   fingerprint: string,
     *   version?: string | null,
     * }} input
     */
    registerMachine({
      userId,
      machineId,
      name,
      platform,
      publicKey,
      fingerprint,
      version = null,
    }) {
      const existing = db
        .prepare("SELECT * FROM machines WHERE id = ?")
        .get(machineId);
      if (existing && String(existing.user_id) !== userId) {
        return {
          error: "This machine is already registered to another account.",
          status: 403,
        };
      }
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
             id, user_id, name, platform, public_key, fingerprint,
             version, token_hash, last_seen_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          machineId,
          userId,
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

    /** @param {string} userId */
    listMachines(userId) {
      const rows = db
        .prepare(
          "SELECT * FROM machines WHERE user_id = ? ORDER BY created_at ASC",
        )
        .all(userId);
      return rows.map(toMachine);
    },

    /** @param {string} machineId @param {string} userId */
    getMachine(machineId, userId) {
      const row = db
        .prepare("SELECT * FROM machines WHERE id = ? AND user_id = ?")
        .get(machineId, userId);
      return row ? toMachine(row) : null;
    },

    /** @param {string} machineId @param {string} userId @param {string} name */
    renameMachine(machineId, userId, name) {
      const result = db
        .prepare("UPDATE machines SET name = ? WHERE id = ? AND user_id = ?")
        .run(name.slice(0, 80), machineId, userId);
      if (result.changes === 0) return null;
      return this.getMachine(machineId, userId);
    },

    /** @param {string} machineId @param {string} userId */
    deleteMachine(machineId, userId) {
      const result = db
        .prepare("DELETE FROM machines WHERE id = ? AND user_id = ?")
        .run(machineId, userId);
      return result.changes > 0;
    },
  };
}
