// The Host settings and MCP server definitions in the state database
// (`host_settings`, `host_mcp_servers`). Every write runs on the one
// catalog writer (state-writes.js), in a transaction of its own.
//
// A definition names its secrets' keys (`envKeys`, `headerKeys`) and never
// their values, which live in the Host's secrets file (host-secrets.js).
import {
  HOST_SETTING_KEYS,
  hostSettingsOf,
  pickHostSettings,
} from "@dream/protocol/host-settings.js";

/**
 * The row that says this Host has been given settings, by a client's edit
 * or its one-time import, so an import never runs on it again.
 */
const INITIALIZED_KEY = "initializedAt";

const parseJson = (value, fallback) => {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const strings = (value) =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

/**
 * An MCP server definition as stored: what `mcpServerConfigSchema`
 * (@dream/protocol/schemas/chat.js) carries, with the names of its secrets (`envKeys`,
 * `headerKeys`, or the keys of `env` and `headers`) instead of their
 * values.
 */
export const mcpServerDefinition = (server) => ({
  args: strings(server.args),
  command: typeof server.command === "string" ? server.command : "",
  createdAt: typeof server.createdAt === "string" ? server.createdAt : null,
  enabled: server.enabled !== false,
  envKeys: strings(server.envKeys ?? Object.keys(server.env ?? {})),
  headerKeys: strings(server.headerKeys ?? Object.keys(server.headers ?? {})),
  id: server.id,
  name: server.name,
  transport: server.transport,
  url: typeof server.url === "string" ? server.url : "",
});

/**
 * The Host settings, each one's stored value or default; the MCP server
 * definitions in order; and whether the Host has been given settings.
 * @param {import("node:sqlite").DatabaseSync} database
 */
export function readHostSettings(database) {
  const rows = database.prepare("SELECT key, value FROM host_settings").all();
  const stored = Object.fromEntries(
    rows.map((row) => [row.key, parseJson(row.value, null)]),
  );
  const mcpServers = database
    .prepare(
      "SELECT id, name, definition, created_at FROM host_mcp_servers ORDER BY sort_order, created_at, id",
    )
    .all()
    .map((row) => {
      const definition = parseJson(row.definition, {});
      return {
        ...definition,
        createdAt: row.created_at,
        envKeys: strings(definition.envKeys),
        headerKeys: strings(definition.headerKeys),
        id: row.id,
        name: row.name,
      };
    });
  return {
    initialized: Object.hasOwn(stored, INITIALIZED_KEY),
    settingKeys: Object.keys(pickHostSettings(stored)),
    mcpServers,
    settings: hostSettingsOf(stored),
  };
}

/**
 * Writes Host settings: the `settings` it names (others are kept) and,
 * when `mcpServers` is a list, that list as the Host's MCP servers in
 * order (definitions, see above). `importOnce`: written only when the Host
 * has never been given settings; `written` says whether it was.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ settings?: unknown, inherit?: string[], mcpServers?: any[], importOnce?: boolean }} change
 */
export function writeHostSettings(
  database,
  { settings, inherit = [], mcpServers, importOnce = false } = {},
) {
  const initialized = database
    .prepare("SELECT 1 FROM host_settings WHERE key = ?")
    .get(INITIALIZED_KEY);
  if (importOnce && initialized) return { written: false };
  if (inherit.length) {
    const remove = database.prepare("DELETE FROM host_settings WHERE key = ?");
    for (const key of inherit) {
      if (HOST_SETTING_KEYS.includes(key)) remove.run(key);
    }
  }
  const now = new Date().toISOString();
  const upsert = database.prepare(
    "INSERT INTO host_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  );
  for (const [key, value] of Object.entries(pickHostSettings(settings))) {
    upsert.run(key, JSON.stringify(value), now);
  }
  if (!initialized) upsert.run(INITIALIZED_KEY, JSON.stringify(now), now);

  if (Array.isArray(mcpServers)) {
    const kept = new Set(mcpServers.map((server) => server.id));
    for (const { id } of database
      .prepare("SELECT id FROM host_mcp_servers")
      .all()) {
      if (!kept.has(id))
        database.prepare("DELETE FROM host_mcp_servers WHERE id = ?").run(id);
    }
    // Names are unique: set each aside first (no name may start with `~`),
    // so two servers may swap names.
    database.prepare("UPDATE host_mcp_servers SET name = '~' || id").run();
    const write = database.prepare(
      "INSERT INTO host_mcp_servers (id, name, sort_order, definition, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order, definition = excluded.definition, updated_at = excluded.updated_at",
    );
    mcpServers.forEach((server, index) => {
      const definition = mcpServerDefinition(server);
      write.run(
        definition.id,
        definition.name,
        index,
        JSON.stringify(definition),
        definition.createdAt ?? now,
        now,
      );
    });
  }
  return { written: true };
}
