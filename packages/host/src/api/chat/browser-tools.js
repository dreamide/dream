import { createCustomMcpServer } from "ai-sdk-provider-claude-code";
import {
  getBrowserBridge,
  getBrowserMcpEndpoint,
  getBrowserToolRelay,
} from "../browser-bridge.js";
import {
  createBrowserToolDefinitions,
  errorResult,
  normalizeAgentUrl,
  toErrorMessage,
} from "./browser-driver.js";
import { browserToolSpecs } from "./browser-tool-specs.js";

export {
  createBrowserToolDefinitions,
  normalizeAgentUrl,
  parseKeyCombo,
} from "./browser-driver.js";

/**
 * Agent tools for Dream's built-in browser panel.
 *
 * Exposed to Claude as an in-process MCP server named `dream-browser`, so the
 * model sees tools like `mcp__dream-browser__browser_navigate`. Everything
 * here drives the same `<webview>` tabs the user sees.
 */

export const BROWSER_MCP_SERVER_NAME = "dream-browser";

/**
 * Fully-qualified names of tools that never change page or app state. Derived
 * directly from `annotations.readOnlyHint` so the pre-allowed list cannot drift
 * from the tool definitions; every mutating tool still goes through `canUseTool`.
 */
export const BROWSER_READ_ONLY_TOOL_IDS = Object.entries(browserToolSpecs)
  .filter(([, def]) => def.annotations?.readOnlyHint === true)
  .map(([name]) => `mcp__${BROWSER_MCP_SERVER_NAME}__${name}`);

/**
 * Tools that cannot run in another machine's window: they read files from
 * the project folder, which is on the host, not where the browser is.
 */
const HOST_ONLY_BROWSER_TOOLS = new Set(["browser_upload_file"]);

/**
 * The browser tools of a process without a browser (a host daemon), each
 * call run in the window that has the project open, through `relay` (the
 * host socket's browser channel). Same names, descriptions and schemas as
 * the window's own; with no window, a call answers that the browser is
 * unavailable.
 * @param {{
 *   relay: { has: (projectId: string) => boolean, call: (projectId: string, tool: string, args: object) => Promise<unknown> },
 *   projectId: string | (() => string | null),
 * }} options
 */
export const createRelayedBrowserToolDefinitions = ({ relay, projectId }) => {
  const resolveProjectId = () =>
    typeof projectId === "function" ? projectId() : projectId;

  const relayed = {};
  for (const [name, def] of Object.entries(browserToolSpecs)) {
    if (HOST_ONLY_BROWSER_TOOLS.has(name)) continue;
    relayed[name] = {
      ...def,
      handler: async (args) => {
        const id = resolveProjectId();
        if (typeof id !== "string" || id.length === 0) {
          return errorResult(
            "No Dream project is associated with this agent turn, so its browser cannot be used.",
          );
        }
        // A URL goes out complete ("localhost:3000" is http://localhost:3000),
        // so the window can tell a loopback address of this host.
        const sent = { ...(args ?? {}) };
        if (typeof sent.url === "string") {
          sent.url = normalizeAgentUrl(sent.url) ?? sent.url;
        }
        try {
          return await relay.call(id, name, sent);
        } catch (error) {
          return errorResult(toErrorMessage(error));
        }
      },
    };
  }
  return relayed;
};

/**
 * The browser tools this process offers for `projectId`: its own browser's
 * when it has one (the desktop app), otherwise a window's through the relay
 * (a host daemon); null with neither.
 */
export const createAvailableBrowserToolDefinitions = ({ projectId }) => {
  const bridge = getBrowserBridge();
  if (bridge) return createBrowserToolDefinitions({ bridge, projectId });
  const relay = getBrowserToolRelay();
  if (relay) return createRelayedBrowserToolDefinitions({ projectId, relay });
  return null;
};

/**
 * In-process MCP server config for the Claude Agent SDK `mcpServers` option.
 * Returns null when there is no project context or no live bridge (e.g. unit
 * tests, or a chat started without a project).
 */
export const createBrowserMcpServer = ({ projectId }) => {
  if (typeof projectId !== "string" || projectId.length === 0) {
    return null;
  }
  const tools = createAvailableBrowserToolDefinitions({ projectId });
  if (!tools) return null;
  return createCustomMcpServer({
    name: BROWSER_MCP_SERVER_NAME,
    tools,
    version: "1.0.0",
  });
};

/**
 * Append Dream's browser MCP endpoint to a user-configured MCP server list,
 * for providers that consume external (HTTP) MCP servers (attachBrowser in
 * browser-attach.js chooses the scope from the Provider's mechanism).
 *
 * - `scope: "project"` (project-url): per-session config, so the URL
 *   carries the project id. Skipped when there is no project.
 * - `scope: "shared"` (shared-url): one long-lived agent process whose
 *   config must stay stable, so the URL is project-agnostic and the endpoint
 *   resolves the project per call (resolveSharedBrowserProject).
 *
 * Returns the input list unchanged when the endpoint or bridge is missing.
 * @param {any[]} mcpServers
 * @param {{ projectId?: string | null, scope?: "project" | "shared" }} [options]
 * @returns {any[]}
 */
export const appendBrowserMcpServer = (
  mcpServers,
  { projectId, scope = "project" } = {},
) => {
  const list = Array.isArray(mcpServers) ? mcpServers : [];
  const endpoint = getBrowserMcpEndpoint();
  if (!endpoint || !(getBrowserBridge() || getBrowserToolRelay())) {
    return list;
  }
  const hasProject = typeof projectId === "string" && projectId.length > 0;
  if (scope === "project" && !hasProject) {
    return list;
  }
  const url =
    scope === "project"
      ? `${endpoint.url}/${encodeURIComponent(projectId)}`
      : endpoint.url;
  return [
    ...list.filter((server) => server?.name !== BROWSER_MCP_SERVER_NAME),
    {
      args: [],
      command: "",
      createdAt: new Date(0).toISOString(),
      enabled: true,
      env: {},
      headers: { ...endpoint.headers },
      id: BROWSER_MCP_SERVER_NAME,
      name: BROWSER_MCP_SERVER_NAME,
      transport: "http",
      url,
    },
  ];
};
