// An MCP server's configuration, as a Host keeps it and a client sends it:
// a repair of anything shaped like one, and of a list of them (invalid
// entries dropped, ids unique).
export const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const MCP_TRANSPORTS = Object.freeze(
  /** @type {const} */ (["stdio", "http", "sse"]),
);
const MCP_TRANSPORT_SET = new Set(MCP_TRANSPORTS);

const isRecord = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const normalizeStringRecord = (raw) => {
  if (!isRecord(raw)) {
    return {};
  }
  const result = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key.length > 0 && typeof value === "string") {
      result[key] = value;
    }
  }
  return result;
};

const normalizeStringArray = (raw) =>
  Array.isArray(raw) ? raw.filter((value) => typeof value === "string") : [];

export const normalizeMcpServer = (raw) => {
  if (!isRecord(raw)) {
    return null;
  }
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const transport = raw.transport;
  if (
    !id ||
    !MCP_SERVER_NAME_PATTERN.test(name) ||
    !MCP_TRANSPORT_SET.has(transport)
  ) {
    return null;
  }
  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (transport === "stdio" && !command) {
    return null;
  }
  if (transport !== "stdio" && !url) {
    return null;
  }
  return {
    args: transport === "stdio" ? normalizeStringArray(raw.args) : [],
    command: transport === "stdio" ? command : "",
    createdAt:
      typeof raw.createdAt === "string" && raw.createdAt
        ? raw.createdAt
        : new Date(0).toISOString(),
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
    env: transport === "stdio" ? normalizeStringRecord(raw.env) : {},
    headers: transport === "stdio" ? {} : normalizeStringRecord(raw.headers),
    id,
    name,
    transport,
    url: transport === "stdio" ? "" : url,
  };
};

export const normalizeMcpServerList = (raw) => {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const entry of raw) {
    const server = normalizeMcpServer(entry);
    if (!server || seen.has(server.id)) {
      continue;
    }
    seen.add(server.id);
    result.push(server);
  }
  return result;
};
