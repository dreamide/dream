// A Host's settings and MCP servers.
import type { McpServerConfig } from "./mcp-servers.js";

/**
 * A host's settings (@dream/protocol/host-settings.js) and MCP servers. A
 * server's `env` and `headers` hold values only for a caller that may
 * manage the host; `envKeys` and `headerKeys` name them for every caller,
 * and `secretsMissing` says one is not set on the host.
 */
export interface HostSettingsResponse {
  initialized: boolean;
  /** Opaque revision of the ordered server list including its secrets. */
  mcpRevision?: string;
  /** Settings explicitly stored on this host, excluding built-in defaults. */
  settingKeys?: string[];
  settings: Record<string, unknown>;
  mcpServers: (McpServerConfig & {
    envKeys: string[];
    headerKeys: string[];
    secretsMissing: boolean;
  })[];
}
