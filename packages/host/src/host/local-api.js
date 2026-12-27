import { describeFetchError } from "@dream/protocol/fetch-error.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { API_SESSION_TOKEN_HEADER } from "../api/shared/session-token.js";
/**
 * Calls a JSON route on a running host daemon's local loopback listener.
 * @param {{
 *   port: number,
 *   token: string,
 *   route: { method: string, path: string },
 *   body?: Record<string, unknown>,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function callLocalHostRoute({
  port,
  token,
  route,
  body,
  timeoutMs = 30_000,
  fetchImpl = fetch,
}) {
  const hasBody = route.method !== "GET" && route.method !== "HEAD";
  let response;
  try {
    response = await fetchImpl(`http://127.0.0.1:${port}${route.path}`, {
      method: route.method,
      headers: {
        ...(hasBody ? { "content-type": "application/json" } : {}),
        [API_SESSION_TOKEN_HEADER]: token,
      },
      ...(hasBody ? { body: JSON.stringify(body ?? {}) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(describeFetchError(error), { cause: error });
  }
  if (!response.ok) {
    const reason = (await response.text().catch(() => "")).trim();
    throw new Error(reason || `The host answered ${response.status}.`);
  }
  return response.json();
}

/**
 * Reads host identity and platform metadata from a running host's local API.
 * @param {{
 *   port: number,
 *   token: string,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function readLocalHostInfo({ port, token, fetchImpl = fetch }) {
  try {
    return await callLocalHostRoute({
      port,
      token,
      route: HOST_ROUTES.hostInfo,
      timeoutMs: 30_000,
      fetchImpl,
    });
  } catch (error) {
    throw new Error(
      `Could not read host identity from the running host: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Reads the current remote-access status from a running local host.
 * @param {{
 *   port: number,
 *   token: string,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function readLocalHostRemoteAccess({
  port,
  token,
  timeoutMs = 30_000,
  fetchImpl = fetch,
}) {
  return callLocalHostRoute({
    port,
    token,
    route: HOST_ROUTES.remoteAccess,
    timeoutMs,
    fetchImpl,
  });
}
