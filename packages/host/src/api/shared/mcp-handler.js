import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

/** A tool's answer: `value` as JSON text. */
export const toolResult = (value) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});

/**
 * A tool that answers with what `invoke` resolves to, given its input
 * checked against `inputSchema`; a refusal or failure is `{ error }` with
 * `isError`. `before` runs first (a turn's tools check the turn is live).
 * @param {string} description
 * @param {import("zod").ZodObject<any>} inputSchema
 * @param {(input: any) => unknown} invoke
 * @param {{ before?: () => void, annotations?: Record<string, unknown>, errorMessage?: string }} [options]
 */
export const defineTool = (
  description,
  inputSchema,
  invoke,
  { before, annotations, errorMessage } = {},
) => ({
  ...(annotations ? { annotations } : {}),
  description,
  inputSchema,
  handler: async (args) => {
    try {
      before?.();
      return toolResult(await invoke(inputSchema.parse(args ?? {})));
    } catch (error) {
      return {
        ...toolResult({
          error:
            errorMessage ??
            (error instanceof Error ? error.message : String(error)),
        }),
        isError: true,
      };
    }
  },
});

/** One stateless JSON MCP request. Authentication belongs to the caller. */
export const createMcpRequestHandler = ({ name, tools }) => {
  const server = new McpServer({ name, version: "1.0.0" });
  for (const [toolName, definition] of Object.entries(tools)) {
    server.registerTool(
      toolName,
      {
        ...(definition.annotations
          ? { annotations: definition.annotations }
          : {}),
        description: definition.description,
        // Keep object-level checks, including rejection of unknown arguments.
        inputSchema: definition.inputSchema,
      },
      (args, extra) => definition.handler(args ?? {}, extra),
    );
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: undefined,
  });
  return async (request) => {
    await server.connect(transport);
    try {
      return await transport.handleRequest(request);
    } finally {
      void server.close().catch(() => {});
    }
  };
};
