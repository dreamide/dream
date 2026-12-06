// The Host's secrets: the values of its MCP servers' environment variables
// and headers, kept out of the state database, which is copied, backed up
// and moved apart from the data directory.
//
//   <data directory>/host-secrets.json   0600
//   { "format": 1, "mcpServers": { "<id>": { "env": {}, "headers": {} } } }
//
// A database other than the default (`dev.db`) has its own file beside it,
// as its remote access settings do. The file is replaced whole (written
// beside it, then renamed over it), so a reader never sees half of one.
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const SECRETS_FORMAT = 1;

/** The secrets file of the state database at `databasePath`. */
export const hostSecretsFileFor = (databasePath) =>
  path.basename(databasePath) === "dream.db"
    ? path.join(path.dirname(databasePath), "host-secrets.json")
    : `${databasePath}.host-secrets.json`;

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const stringRecord = (value) =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter(([, item]) => typeof item === "string"),
      )
    : {};

/**
 * @typedef {{ env: Record<string, string>, headers: Record<string, string> }} McpSecrets
 */

/**
 * The secrets in `file`. A missing file holds none; an unreadable one is
 * reported and read as none, so a definition reads as "not set" rather
 * than stopping the Host.
 * @param {string} file
 */
export function createHostSecrets(file) {
  /** @type {Map<string, McpSecrets> | null} */
  let cache = null;

  const load = () => {
    if (cache) return cache;
    cache = new Map();
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if (error?.code !== "ENOENT")
        console.warn(`[host] Unable to read ${file}.`, error);
      return cache;
    }
    try {
      const record = JSON.parse(text);
      for (const [id, secrets] of Object.entries(
        isRecord(record?.mcpServers) ? record.mcpServers : {},
      )) {
        cache.set(id, {
          env: stringRecord(secrets?.env),
          headers: stringRecord(secrets?.headers),
        });
      }
    } catch (error) {
      console.warn(`[host] ${file} is not a secrets file.`, error);
    }
    return cache;
  };

  const save = (next) => {
    mkdirSync(path.dirname(file), { recursive: true });
    const partial = `${file}.${process.pid}.partial`;
    writeFileSync(
      partial,
      `${JSON.stringify({ format: SECRETS_FORMAT, mcpServers: Object.fromEntries(next) }, null, 2)}\n`,
      { mode: 0o600 },
    );
    // `mode` applies only to a file it creates.
    chmodSync(partial, 0o600);
    renameSync(partial, file);
    cache = next;
  };

  return {
    file,
    /**
     * One server's secrets, or null when the file has none for it.
     * @param {string} id
     * @returns {McpSecrets | null}
     */
    mcpServer: (id) => load().get(id) ?? null,

    /**
     * Sets the secrets of the servers `servers` names (each one's `env`
     * and `headers`), and keeps every other server's.
     * @param {{ id: string, env?: unknown, headers?: unknown }[]} servers
     */
    setMcpServers(servers) {
      const next = new Map(load());
      for (const server of servers) {
        next.set(server.id, {
          env: stringRecord(server.env),
          headers: stringRecord(server.headers),
        });
      }
      save(next);
    },

    /** Every server's secrets, to `restore` later. */
    snapshot: () => new Map(load()),

    /**
     * Puts back what `snapshot` returned.
     * @param {Map<string, McpSecrets>} saved
     */
    restore(saved) {
      save(new Map(saved));
    },

    /**
     * Drops the secrets of every server not in `ids`.
     * @param {Iterable<string>} ids
     */
    keepMcpServers(ids) {
      const kept = new Set(ids);
      const current = load();
      if ([...current.keys()].every((id) => kept.has(id))) return;
      save(new Map([...current].filter(([id]) => kept.has(id))));
    },
  };
}
