import {
  MCP_SERVER_NAME_PATTERN,
  normalizeMcpServer as normalizeProtocolMcpServer,
  normalizeMcpServerList as normalizeProtocolMcpServerList,
} from "@dream/protocol/mcp-servers.js";
import {
  PROVIDER_CAPABILITIES,
  PROVIDER_IDS,
} from "@dream/protocol/provider-capabilities.js";
import type {
  AiProvider,
  AppSettings,
  McpServerConfig,
  McpServerTransport,
} from "@/types/ide";

export { MCP_SERVER_NAME_PATTERN };

const KEY_VALUE_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const MCP_TRANSPORTS: McpServerTransport[] = ["stdio", "http", "sse"];

export const MCP_PROVIDER_SUPPORT: Record<AiProvider, boolean> =
  Object.fromEntries(
    PROVIDER_IDS.map((provider) => [
      provider,
      PROVIDER_CAPABILITIES[provider].mcp,
    ]),
  ) as Record<AiProvider, boolean>;

export const isValidMcpServerName = (name: string): boolean =>
  MCP_SERVER_NAME_PATTERN.test(name);

export const sanitizeMcpServerName = (raw: string): string => {
  const replaced = raw.trim().replace(/[^A-Za-z0-9_-]+/g, "-");
  const stripped = replaced.replace(/^[^A-Za-z0-9]+/, "");
  return stripped.length > 0 ? stripped : "server";
};

export const isMcpServerTransport = (
  value: unknown,
): value is McpServerTransport =>
  typeof value === "string" &&
  MCP_TRANSPORTS.includes(value as McpServerTransport);

export const normalizeBooleanRecord = (
  raw: unknown,
): Record<string, boolean> => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key.length > 0 && typeof value === "boolean") {
      result[key] = value;
    }
  }
  return result;
};

export const normalizeMcpServer = (raw: unknown): McpServerConfig | null =>
  normalizeProtocolMcpServer(raw) as McpServerConfig | null;

export const normalizeMcpServerList = (raw: unknown): McpServerConfig[] =>
  normalizeProtocolMcpServerList(raw) as McpServerConfig[];

/**
 * Builds a disabled draft when copying an MCP server between Hosts. Never
 * copies secret env/header values, command arguments, signed URL paths, or
 * embedded URL credentials.
 */
export const copyMcpServerDefinition = (
  server: McpServerConfig,
): McpServerConfig => {
  const blankValues = (record: Record<string, string>) =>
    Object.fromEntries(Object.keys(record).map((key) => [key, ""]));
  let url = "";
  if (server.url) {
    try {
      const parsed = new URL(server.url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        url = parsed.origin;
      }
    } catch {
      /* Enter the URL on the destination. */
    }
  }
  return {
    args: [],
    command: server.command.trim().split(/\s/)[0] ?? "",
    createdAt: "",
    enabled: false,
    env: blankValues(server.env),
    headers: blankValues(server.headers),
    id: "",
    name: server.name,
    transport: server.transport,
    url,
  };
};

export type McpServerInput = Omit<McpServerConfig, "id" | "createdAt">;

export const createMcpServer = (input: McpServerInput): McpServerConfig => ({
  ...input,
  createdAt: new Date().toISOString(),
  id: crypto.randomUUID(),
});

export const resolveEffectiveMcpServers = (
  settings: Pick<AppSettings, "mcpServers">,
): McpServerConfig[] => settings.mcpServers.filter((server) => server.enabled);

export const parseArgsLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

export const formatArgsLines = (args: string[]): string => args.join("\n");

export interface KeyValueParseError {
  line: number;
  message: "invalid-format" | "invalid-key";
}

export interface KeyValueParseResult {
  errors: KeyValueParseError[];
  values: Record<string, string>;
}

export const parseKeyValueLines = (text: string): KeyValueParseResult => {
  const values: Record<string, string> = {};
  const errors: KeyValueParseError[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      return;
    }
    const separatorIndex = line.indexOf("=");
    if (separatorIndex <= 0) {
      errors.push({ line: index + 1, message: "invalid-format" });
      return;
    }
    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    if (!KEY_VALUE_KEY_PATTERN.test(key)) {
      errors.push({ line: index + 1, message: "invalid-key" });
      return;
    }
    values[key] = value;
  });
  return { errors, values };
};

export const formatKeyValueLines = (record: Record<string, string>): string =>
  Object.entries(record)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

export const describeMcpServerTarget = (server: McpServerConfig): string =>
  server.transport === "stdio"
    ? [server.command, ...server.args].join(" ")
    : server.url;
