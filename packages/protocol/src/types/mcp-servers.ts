// MCP servers: their configuration, and candidates to import.

export type McpServerTransport = "stdio" | "http" | "sse";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpServerTransport;
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  enabled: boolean;
  createdAt: string;
}

export type McpImportSourceKind = "claudeUser" | "claudeProject" | "codexUser";

export interface McpImportCandidate {
  args: string[];
  command: string;
  env: Record<string, string>;
  headers: Record<string, string>;
  name: string;
  sources: { kind: McpImportSourceKind; path: string }[];
  transport: McpServerTransport;
  url: string;
  warnings: string[];
}

export interface McpImportCandidatesResponse {
  candidates: McpImportCandidate[];
}
