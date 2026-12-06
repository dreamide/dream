// One Operation (operations.js) run for one caller, whichever binding it
// came through: HTTP (hub-routes.js) and MCP (hub-mcp.js) both call here,
// so the same input gives the same answer. Its input is already checked
// against the Operation's schema; what it names must be in the caller's
// reach (host/auth/grants.js), checked here before it runs.

import { hasScope } from "@dream/protocol/scopes.js";
import { grantOf, reachesAll } from "../../host/auth/grants.js";

/**
 * @param {ReturnType<typeof import("../../host/hub.js").createHub>} hub
 * @param {import("./operations.js").HubOperation} operation
 * @param {Record<string, any>} data
 * @param {{
 *   principal: { kind: string, scopes: readonly string[] },
 *   origin?: string | null,
 *   signal?: AbortSignal,
 *   streamEvents?: (grant: ReturnType<typeof grantOf>) => import("./operations.js").OperationContext["streamEvents"],
 * }} caller
 *   `streamEvents`: makes the catalog event stream for a Grant (HTTP only).
 */
export const invokeOperation = async (
  hub,
  operation,
  data,
  { principal, origin = null, signal, streamEvents },
) => {
  const grant = grantOf(principal);
  await hub.assertReach(operation.reach, data, grant);
  return operation.run(hub, data, {
    grant,
    // Host secrets reach every Project's runs: only a Grant that reaches
    // every Project reads them.
    mayManage: hasScope(principal.scopes ?? [], "manage") && reachesAll(grant),
    origin,
    principal,
    signal,
    streamEvents: streamEvents?.(grant),
  });
};

/**
 * Whether `principal` may call `operation` at all: its scope, and, for a
 * Grant that reaches only some Projects, an Operation that can be in its
 * reach. What one names is checked when it is called.
 * @param {import("./operations.js").HubOperation} operation
 * @param {{ kind: string, scopes: readonly string[] }} principal
 */
export const offersOperation = (operation, principal) => {
  if (!hasScope(principal.scopes ?? [], operation.scope)) return false;
  const grant = grantOf(principal);
  if (reachesAll(grant)) return true;
  if (operation.reach === "every") return false;
  // Only a reach of its own Projects may make one.
  if (operation.reach === "create" || operation.makesProject)
    return grant.reach.mode === "own";
  return true;
};
