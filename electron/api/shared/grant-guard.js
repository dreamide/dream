// The checks every request an App token makes passes, on both listeners,
// before any handler runs: the scope its route needs (the route table's
// `remote`, as for a paired device) and, for a Grant that reaches only some
// Projects, a Hub API route, which checks what it names against the reach.
// Every other route reaches any Project, or the Host's filesystem, by path.
//
// Browser apps: a token may name the origins it is used from. A request
// from another origin is refused; one from a named origin is answered with
// that origin allowed (bearer only, never a cookie), and a preflight is
// answered for an origin some live token names.

import { hasScope } from "@dream/protocol/scopes.js";
import { grantOf, reachesAll } from "../../host/auth/grants.js";
import { isHubRequest, requiredScope } from "../../host/auth/route-policy.js";

/** Headers a browser app may send and read. */
const ALLOWED_HEADERS =
  "authorization, content-type, last-event-id, mcp-protocol-version, mcp-session-id, x-dream-client-id";
const EXPOSED_HEADERS = "x-dream-turn-id";

/**
 * Why `principal` may not make this request, as a response; null when it
 * may. Only App tokens are checked here: the launch token and a device's
 * session have their own listener's checks.
 * @param {import("hono").Context} c
 * @param {{ kind: string, scopes: readonly string[], origins?: string[] }} principal
 * @param {{ ownOrigins?: readonly string[] }} [options]
 *   `ownOrigins`: the listener's own origins, which no token need name.
 */
export const grantRefusal = async (c, principal, { ownOrigins = [] } = {}) => {
  if (principal.kind !== "app") return null;
  const origin = c.req.header("origin");
  if (
    origin !== undefined &&
    !ownOrigins.includes(origin) &&
    !principal.origins?.includes(origin)
  ) {
    return c.text("This token is not for use from that origin.", 403);
  }
  const scope = await requiredScope(c);
  if (scope === null) return c.text("Not found.", 404);
  const grant = grantOf(principal);
  if (!hasScope(grant.scopes, scope)) {
    return c.text(`This token does not allow that (needs ${scope}).`, 403);
  }
  if (!reachesAll(grant) && !isHubRequest(c)) {
    return c.text(
      "This token reaches only some Projects: use the Hub API (/api/v1).",
      403,
    );
  }
  return null;
};

/** The bearer App token a request carries, or null. */
export const bearerAppToken = (c) => {
  const header = c.req.header("authorization");
  const value = header?.startsWith("Bearer ")
    ? header.slice("Bearer ".length).trim()
    : "";
  return value.startsWith("dapp.") ? value : null;
};

/** Allows `origin` to read this response (a browser app's token names it). */
export const allowOrigin = (c, origin) => {
  c.header("Access-Control-Allow-Origin", origin);
  c.header("Access-Control-Expose-Headers", EXPOSED_HEADERS);
  c.header("Vary", "Origin", { append: true });
};

/**
 * A browser's preflight for an origin some live App token names, answered;
 * null for any other request.
 * @param {import("hono").Context} c
 * @param {{ allowsOrigin: (origin: string) => Promise<boolean> }} auth
 */
export const answerPreflight = async (c, auth) => {
  const origin = c.req.header("origin");
  if (
    c.req.method !== "OPTIONS" ||
    !origin ||
    !c.req.header("access-control-request-method") ||
    !(await auth.allowsOrigin(origin))
  ) {
    return null;
  }
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Headers": ALLOWED_HEADERS,
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    },
    status: 204,
  });
};
