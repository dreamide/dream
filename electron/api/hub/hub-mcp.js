// The Hub API's MCP binding: every Operation offered over MCP
// (operations.js, `mcp`) as a tool at /api/v1/mcp, on both listeners, with
// the same credentials as HTTP. A tool's name is its Operation's with `_`
// for `.` (`runs.start` is `runs_start`); its input is the Operation's, as
// one object; its answer is the Operation's JSON, or `{ error }` with
// `isError` (an argument of the wrong type is refused by the MCP SDK
// first, as plain text). Each call runs through invoke.js, as HTTP's does.
//
// The list is the caller's: a tool its scope, or the reach of its Grant,
// could never use is not offered. Stateless, JSON answers only: a GET,
// which would open a stream, is answered 405.

import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { CLIENT_ID_HEADER } from "@dream/protocol/schemas/catalog.js";
import { LOCAL_PRINCIPAL } from "../../host/auth/host-auth.js";
import { createMcpRequestHandler, defineTool } from "../shared/mcp-handler.js";
import { registerRoute } from "../shared/register-route.js";
import { invokeOperation, offersOperation } from "./invoke.js";
import { HUB_OPERATIONS } from "./operations.js";

/** An Operation's tool name: `runs.start` is `runs_start`. */
export const hubToolName = (operation) => operation.name.replaceAll(".", "_");

/**
 * The tools `principal` is offered, each calling its Operation on `hub`.
 * @param {ReturnType<typeof import("../../host/hub.js").createHub>} hub
 * @param {{ principal: { kind: string, scopes: readonly string[] }, origin?: string | null, signal?: AbortSignal }} caller
 */
export const hubTools = (hub, caller) =>
  Object.fromEntries(
    HUB_OPERATIONS.filter(
      (operation) =>
        operation.mcp && offersOperation(operation, caller.principal),
    ).map((operation) => [
      hubToolName(operation),
      defineTool(
        operation.description,
        /** @type {any} */ (operation.input),
        (data) => invokeOperation(hub, operation, data, caller),
        operation.scope === "view"
          ? { annotations: { readOnlyHint: true } }
          : undefined,
      ),
    ]),
  );

/**
 * @param {import("hono").Hono} app
 * @param {{ hub: ReturnType<typeof import("../../host/hub.js").createHub> }} services
 */
export const registerHubMcp = (app, { hub }) => {
  registerRoute(app, HOST_ROUTES.hubMcp, async (c) => {
    const tools = hubTools(hub, {
      origin: c.req.header(CLIENT_ID_HEADER) ?? null,
      principal: c.get("principal") ?? LOCAL_PRINCIPAL,
      signal: c.req.raw.signal,
    });
    // Unread by the guards (its row asks nothing of the body): the
    // transport reads it, within its own size limit.
    return createMcpRequestHandler({ name: "dream-host", tools })(c.req.raw);
  });
  registerRoute(
    app,
    HOST_ROUTES.hubMcpStream,
    () =>
      new Response("This endpoint answers POST only.", {
        headers: { Allow: "POST" },
        status: 405,
      }),
  );
};
