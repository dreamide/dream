// App tokens in the host's state database: written by the save queue's
// worker, read once when the host starts. A row holds a verifier of the
// token's secret, never the secret, and the Grant it carries.

/**
 * @typedef {object} AppTokenRecord
 * @property {string} id
 * @property {string} name
 * @property {string[]} scopes
 * @property {{ mode: string, projectIds?: string[] }} reach
 * @property {string} ceiling a permission mode
 * @property {string[]} origins browser origins it may be used from
 * @property {string} verifier sha256 of the secret, hex
 * @property {string} grantedBy `local`, a session id, or `pairing:<id>`
 * @property {string} createdAt
 * @property {string | null} lastUsedAt
 * @property {string | null} expiresAt
 * @property {string | null} revokedAt
 */

const parse = (text, fallback) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

const fromRow = (row) => ({
  ceiling: row.permission_ceiling,
  createdAt: row.created_at,
  expiresAt: row.expires_at ?? null,
  grantedBy: row.granted_by,
  id: row.id,
  lastUsedAt: row.last_used_at ?? null,
  name: row.name,
  origins: parse(row.origins, []),
  reach: parse(row.reach, { mode: "own" }),
  revokedAt: row.revoked_at ?? null,
  scopes: parse(row.scopes, []),
  verifier: row.verifier,
});

/**
 * Every token not revoked or expired long ago.
 * @returns {AppTokenRecord[]}
 */
export const readAppTokens = (database) =>
  database
    .prepare("SELECT * FROM app_tokens ORDER BY created_at")
    .all()
    .map(fromRow);

/**
 * One write to the tokens table:
 *   { type: "save", token }            insert a token
 *   { type: "touch", id, lastUsedAt }
 *   { type: "revoke", id, revokedAt }
 *   { type: "prune", before }          drop rows expired or revoked before
 * @returns {boolean} whether a row changed
 */
export function writeAppToken(database, operation) {
  switch (operation?.type) {
    case "save": {
      const token = /** @type {AppTokenRecord} */ (operation.token);
      database
        .prepare(
          `INSERT INTO app_tokens
             (id, name, scopes, reach, permission_ceiling, origins, verifier,
              granted_by, created_at, last_used_at, expires_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          token.id,
          token.name,
          JSON.stringify(token.scopes),
          JSON.stringify(token.reach),
          token.ceiling,
          JSON.stringify(token.origins),
          token.verifier,
          token.grantedBy,
          token.createdAt,
          token.lastUsedAt ?? null,
          token.expiresAt ?? null,
          token.revokedAt ?? null,
        );
      return true;
    }
    case "touch":
      return (
        database
          .prepare(
            "UPDATE app_tokens SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL",
          )
          .run(operation.lastUsedAt, operation.id).changes > 0
      );
    case "revoke":
      return (
        database
          .prepare(
            "UPDATE app_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
          )
          .run(operation.revokedAt, operation.id).changes > 0
      );
    case "prune":
      return (
        database
          .prepare(
            "DELETE FROM app_tokens WHERE (expires_at IS NOT NULL AND expires_at < ?) OR (revoked_at IS NOT NULL AND revoked_at < ?)",
          )
          .run(operation.before, operation.before).changes > 0
      );
    default:
      throw new Error(`Unknown App token write: ${operation?.type}`);
  }
}
