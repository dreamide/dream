// Request-context auth and Grant enforcement shared across the Host's HTTP
// listeners (app.js, remote-app.js):
//   - `setRequestAuth` attaches the authenticated `principal` to the Hono
//     context once per request; `requestPrincipal` and `requestGrant` read it
//     consistently across every route handler (defaulting to `LOCAL_PRINCIPAL`
//     only in bare route mounts without listener middleware).
//   - `authorizeRemoteRequest` / `grantRefusal` evaluate route scope, browser
//     app origins, and partial-reach restrictions once per request through
//     `canUseRoute` (host/auth/grants.js).
//
// Browser apps: a token may name the origins it is used from. A request from
// another origin is refused; one from a named origin is answered with that
// origin allowed (bearer only, never a cookie), and a preflight is answered
// for an origin some live token names.

import { canUseRoute, grantOf } from "../../host/auth/grants.js";
import { LOCAL_PRINCIPAL } from "../../host/auth/host-auth.js";
import { isHubRequest, requiredScope } from "../../host/auth/route-policy.js";

/** Headers a browser app may send and read. */
const ALLOWED_HEADERS =
  "authorization, content-type, last-event-id, mcp-protocol-version, mcp-session-id, x-dream-client-id";
const EXPOSED_HEADERS = "x-dream-turn-id";

/**
 * Attaches `principal` to the Hono request context.
 * @param {import("hono").Context} c
 * @param {{ kind: string, scopes: readonly string[] }} principal
 */
export const setRequestAuth = (c, principal) => {
  c.set("principal", principal);
};

/**
 * The request's authenticated principal (defaulting to `LOCAL_PRINCIPAL` only
 * in bare route mounts without listener middleware).
 * @param {import("hono").Context} c
 */
export const requestPrincipal = (c) => c.get("principal") ?? LOCAL_PRINCIPAL;

/**
 * The request's resolved Grant, derived from `requestPrincipal(c)`.
 * @param {import("hono").Context} c
 */
export const requestGrant = (c) => grantOf(requestPrincipal(c));

/**
 * Maps a `canUseRoute` refusal reason to its HTTP response.
 * @param {import("hono").Context} c
 * @param {{ ok: false, reason: "not-served" | "scope" | "reach", scope?: string }} refusal
 * @param {"token" | "device"} subject
 */
const routeRefusalResponse = (c, refusal, subject) => {
  if (refusal.reason === "not-served") return c.text("Not found.", 404);
  if (refusal.reason === "scope") {
    return c.text(
      subject === "device"
        ? `This device's access does not allow that (needs ${refusal.scope}).`
        : `This token does not allow that (needs ${refusal.scope}).`,
      403,
    );
  }
  return c.text(
    "This token reaches only some Projects: use the Hub API (/api/v1).",
    403,
  );
};

/**
 * Why `principal` may not make this request, as a response; null when it
 * may. Only App tokens are checked here: the launch token and a device's
 * session have their own listener's checks (see `authorizeRemoteRequest`).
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
  const verdict = canUseRoute(grantOf(principal), {
    isHub: isHubRequest(c),
    scope,
  });
  return verdict.ok ? null : routeRefusalResponse(c, verdict, "token");
};

/**
 * Authorizes a remote-listener request (paired device session or App token) in
 * a single `requiredScope` pass: checks browser-app origin, route scope, and
 * partial-reach restrictions.
 * @param {import("hono").Context} c
 * @param {{ kind: string, scopes: readonly string[], origins?: string[] }} principal
 * @param {{ ownOrigins?: readonly string[] }} [options]
 */
export const authorizeRemoteRequest = async (
  c,
  principal,
  { ownOrigins = [] } = {},
) => {
  if (principal.kind === "app") {
    return grantRefusal(c, principal, { ownOrigins });
  }
  const scope = await requiredScope(c);
  const verdict = canUseRoute(grantOf(principal), {
    isHub: isHubRequest(c),
    scope,
  });
  return verdict.ok ? null : routeRefusalResponse(c, verdict, "device");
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
