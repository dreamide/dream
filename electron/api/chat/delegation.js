// A turn's own MCP scope: the tools an agent in a Chat run gets for its
// conversation, under a token that lives as long as the turn. The
// orchestration tools are the turn's Operations (api/hub/operations.js,
// TURN_OPERATIONS) by their tool names; a Bot's turn gets its Bot tools in
// the same scope. Served over HTTP at the orchestration endpoint, or handed
// to Codex as its thread's own tools.
import { randomUUID } from "node:crypto";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { TURN_OPERATIONS } from "../hub/operations.js";
import { getProvider, listProviders } from "../providers/registry.js";
import { createMcpRequestHandler, defineTool } from "../shared/mcp-handler.js";

export const ORCHESTRATION_MCP_PATH = HOST_ROUTES.orchestrationMcp.path;

/**
 * `botTools`: the tools a Bot's turns get besides these (bot-tools.js).
 */
export function createDelegationService({
  catalog,
  scheduler,
  providers = { get: getProvider, list: listProviders },
  botTools = null,
}) {
  const scopes = new Map();
  let endpoint;
  return {
    setEndpoint(baseUrl) {
      endpoint = `${baseUrl}${ORCHESTRATION_MCP_PATH}`;
    },
    async handle(request) {
      const token = request.headers
        .get("authorization")
        ?.replace(/^Bearer /, "");
      const scope = scopes.get(token);
      if (!scope || scope.signal.aborted)
        return new Response("Expired or invalid task scope.", { status: 401 });
      return createMcpRequestHandler({
        name: "dream-orchestration",
        tools: scope.tools,
      })(request);
    },
    /**
     * The tools of one turn, live until `signal` aborts or `close`. `bot`:
     * the Bot whose project the turn's chat is in, whose tools it gets too.
     * @param {any} run
     * @param {AbortSignal} signal
     * @param {{ bot?: { id: string } | null }} [options]
     */
    open(run, signal, { bot = null } = {}) {
      const parent = providers.get(run.request.provider);
      if (!parent.mcp) return { tools: null, mcpServers: [], close() {} };
      const token = randomUUID();
      const active = () => {
        if (signal.aborted || !scopes.has(token))
          throw new Error("Parent turn is no longer active.");
      };
      const services = { catalog, providers, scheduler };
      const turn = { active, run };
      const tools = Object.fromEntries(
        TURN_OPERATIONS.map((operation) => [
          operation.tool,
          defineTool(
            operation.description,
            operation.input,
            (input) => operation.run(services, input, { turn }),
            { before: active },
          ),
        ]),
      );
      // A Bot's turn has its tools in the same scope.
      if (bot && botTools) {
        for (const [name, tool] of Object.entries(
          botTools.forTurn({
            active,
            bot,
            botRunId: run.request?.botRun?.botRunId ?? null,
            chatId: run.chatId,
            permissionMode: run.request?.permissionMode,
          }),
        ))
          tools[name] = defineTool(
            tool.description,
            tool.inputSchema,
            tool.handler,
            { before: active },
          );
      }
      const close = () => {
        scopes.delete(token);
        signal.removeEventListener("abort", close);
      };
      scopes.set(token, { tools, signal });
      signal.addEventListener("abort", close, { once: true });
      if (signal.aborted) close();
      // Codex tools are bound to a thread. Never put a run token into its
      // shared process-wide MCP configuration.
      return {
        tools,
        close,
        mcpServers:
          parent.id === "openai" || !endpoint
            ? []
            : [
                {
                  id: "dream-orchestration",
                  name: "dream_orchestration",
                  enabled: true,
                  transport: "http",
                  url: endpoint,
                  headers: { Authorization: `Bearer ${token}` },
                },
              ],
      };
    },
  };
}
