// Shared local-host relay orchestration used by both `dream-host remote`
// (remote-cli.js) and Dream Host Manager (packages/host-manager/control.js).
//
// Keeps host-identity reading, remote-access status, relay machine
// registration, enabling/reconnecting outbound relay access, and
// disabling/clearing saved credentials in one tested module.

import os from "node:os";
import { describeFetchError } from "@dream/protocol/fetch-error.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { API_SESSION_TOKEN_HEADER } from "../api/shared/session-token.js";

const sanitizeRelayDetail = (/** @type {unknown} */ text) =>
  Array.from(String(text ?? ""), (ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f ? " " : ch;
  })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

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

/**
 * Retries/checks the outbound relay connection on a running local host.
 * @param {{
 *   port: number,
 *   token: string,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function checkLocalHostRelay({
  port,
  token,
  timeoutMs = 180_000,
  fetchImpl = fetch,
}) {
  return callLocalHostRoute({
    port,
    token,
    route: HOST_ROUTES.remoteAccessCheck,
    timeoutMs,
    fetchImpl,
  });
}

/**
 * Registers a host's identity with a Dream Relay server using a relay API key
 * and returns the issued per-machine token.
 * @param {{
 *   relayUrl: string,
 *   apiKey: string,
 *   hostInfo: {
 *     hostId: string,
 *     platform?: string,
 *     publicKey: string,
 *     fingerprint: string,
 *     version?: string | null,
 *   },
 *   machineName: string,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function registerHostWithRelay({
  relayUrl,
  apiKey,
  hostInfo,
  machineName,
  fetchImpl = fetch,
}) {
  let response;
  try {
    response = await fetchImpl(`${relayUrl}/relay/machines/register`, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        machineId: hostInfo.hostId,
        name: machineName,
        platform: hostInfo.platform ?? process.platform,
        publicKey: hostInfo.publicKey,
        fingerprint: hostInfo.fingerprint,
        version: hostInfo.version ?? null,
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new Error(
      `Could not reach relay at ${relayUrl}: ${describeFetchError(error)}.`,
      { cause: error },
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `Relay rejected the API key (${response.status}). Check your relay API key.`,
    );
  }
  if (!response.ok) {
    const raw = (await response.text().catch(() => "")).trim();
    let detail = raw;
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.error === "string" && parsed.error.trim()) {
        detail = parsed.error.trim();
      }
    } catch {
      // Plain text error.
    }
    const safeDetail = sanitizeRelayDetail(detail);
    throw new Error(
      `Could not register host with relay at ${relayUrl}: ${safeDetail || `HTTP ${response.status}`}`,
    );
  }
  let registered;
  try {
    registered = await response.json();
  } catch {
    throw new Error("Relay returned an invalid response.");
  }
  if (
    !registered ||
    typeof registered.machineToken !== "string" ||
    !registered.machineToken.trim()
  ) {
    throw new Error("Relay did not return a machine token.");
  }
  return registered.machineToken.trim();
}

/**
 * Enables outbound relay access on a running local host. When `relayUrl` and
 * `apiKey` are supplied, registers the host first; when omitted, reconnects
 * using the host's saved relay credentials.
 * @param {{
 *   port: number,
 *   token: string,
 *   name?: string,
 *   relayUrl?: string,
 *   apiKey?: string,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function enableLocalHostRelay({
  port,
  token,
  name,
  relayUrl,
  apiKey,
  timeoutMs = 180_000,
  fetchImpl = fetch,
}) {
  const trimmedName =
    typeof name === "string" && name.trim() ? name.trim() : "";

  if (!relayUrl && !apiKey) {
    return callLocalHostRoute({
      port,
      token,
      route: HOST_ROUTES.remoteAccessEnable,
      body: {
        mode: "relay",
        ...(trimmedName ? { machineName: trimmedName } : {}),
      },
      timeoutMs,
      fetchImpl,
    });
  }

  if (!relayUrl || !apiKey) {
    throw new Error("Both relayUrl and apiKey are required to register.");
  }

  const hostInfo = await readLocalHostInfo({ port, token, fetchImpl });
  const machineName = trimmedName || os.hostname();
  const machineToken = await registerHostWithRelay({
    relayUrl,
    apiKey,
    hostInfo,
    machineName,
    fetchImpl,
  });
  return callLocalHostRoute({
    port,
    token,
    route: HOST_ROUTES.remoteAccessEnable,
    body: {
      mode: "relay",
      relayUrl,
      machineToken,
      machineName,
    },
    timeoutMs,
    fetchImpl,
  });
}

/**
 * Disables outbound relay access on a running local host, optionally clearing
 * saved relay credentials (`clearCredentials: true`, invoking `logout()`).
 * @param {{
 *   port: number,
 *   token: string,
 *   clearCredentials?: boolean,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function disableLocalHostRelay({
  port,
  token,
  clearCredentials = false,
  timeoutMs = 15_000,
  fetchImpl = fetch,
}) {
  return callLocalHostRoute({
    port,
    token,
    route: HOST_ROUTES.remoteAccessDisable,
    body: clearCredentials ? { clearCredentials: true } : {},
    timeoutMs,
    fetchImpl,
  });
}
