// Unified Host remote-access controller: outbound E2EE Dream Relay by default
// (relay-client.js), or a start-up reverse-proxy override (`--remote-port`,
// `--remote-origin`, `--trust-forwarded-host`, host/options.js).
//
// Both modes expose one lifecycle contract (`status`, `start`, `refresh`,
// `enable`, `disable`, `logout`, `close`) and report the same status shape
// (`phase`, `address`, `lockedBy`, read by @dream/protocol/remote-access-view.js):
//   phase     off       not serving remote clients
//             checking  connecting or verifying reachability
//             ready     connected to the relay or verified through `address`
//             notReady  enabled, and not reachable (`problem` says why, or
//                       there is no public address to check)
//   address   the verified origin / relay web URL when ready, else requested
//   lockedBy  the start-up options that set proxy override mode, or null

import { rmSync } from "node:fs";
import path from "node:path";
import { describeFetchError } from "@dream/protocol/fetch-error.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { createRelayRemoteAccess } from "../relay-client.js";

const VERIFY_TIMEOUT_MS = 8_000;

/**
 * A problem the operator can act on: `{ code, message, url, params?, refused? }`.
 */
const asProblem = (error) =>
  error?.problemCode
    ? {
        code: error.problemCode,
        message: error.message,
        url: error.url ?? null,
        ...(error.params ? { params: error.params } : {}),
      }
    : {
        code: "failed",
        message: error instanceof Error ? error.message : String(error),
        url: null,
      };

/**
 * Creates a proxy-override remote-access controller for hosts started with
 * `--remote-port`. Runtime `enable`, `disable`, and `logout` calls are refused
 * with `code: "overridden"` until the host restarts without those flags.
 *
 * @param {{
 *   dataDirectory?: string,
 *   settingsFile?: string,
 *   hostId: () => string,
 *   listen: (options: { port: number, publicOrigins: string[], trustForwardedHost: boolean }) => Promise<{ port: number, origins: string[] }>,
 *   close: () => Promise<void>,
 *   fetchImpl?: typeof fetch,
 *   now?: () => string,
 *   override: {
 *     port: number,
 *     origins: string[],
 *     trustForwardedHost: boolean,
 *     sources: Record<string, string>,
 *   },
 * }} options
 */
export function createProxyRemoteAccess({
  dataDirectory,
  settingsFile = dataDirectory
    ? path.join(dataDirectory, "remote-access.json")
    : undefined,
  hostId,
  listen,
  close,
  fetchImpl = (...args) => fetch(...args),
  now = () => new Date().toISOString(),
  override,
}) {
  const retiredConnectorDirectory = settingsFile
    ? `${settingsFile}.cloudflare`
    : null;
  let listening = null; // { port, origin }
  let origin = null; // the verified public origin
  let tried = null; // the public origin the last apply checked
  let problem = null;
  let checkedAt = null;
  let checking = true;
  let queue = Promise.resolve();
  const serially = (work) => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  const lockedBy = () => {
    const names = Object.values(override.sources ?? {});
    return names.length ? names : ["--remote-port"];
  };

  const status = () => {
    const requestedOrigin = override.origins[0] ?? null;
    const phase = origin ? "ready" : checking ? "checking" : "notReady";
    return {
      checkedAt,
      configured: true,
      enabled: true,
      httpsPort: 443,
      listening: listening !== null,
      lockedBy: lockedBy(),
      mode: /** @type {const} */ ("proxy"),
      origin,
      override: { sources: override.sources },
      phase,
      port: listening?.port ?? override.port,
      problem,
      ready: phase === "ready",
      requestedOrigin,
      address: origin ?? tried ?? requestedOrigin,
    };
  };

  const refuseLocked = () => {
    const sources = lockedBy();
    problem = {
      code: "overridden",
      message: `Remote access is set by ${sources.join(", ")} when the host starts. Start the host without those options to change remote access here.`,
      params: { sources: override.sources },
      refused: true,
      url: null,
    };
    return status();
  };

  const listenOn = async () => {
    if (listening) return listening.port;
    try {
      const started = await listen({
        port: override.port,
        publicOrigins: override.origins,
        trustForwardedHost: override.trustForwardedHost,
      });
      listening = { origin: override.origins[0] ?? null, port: started.port };
      return started.port;
    } catch (error) {
      if (error?.code === "EADDRINUSE") {
        throw Object.assign(
          new Error(
            `Port ${override.port} on this computer is already in use. Choose another port for remote access.`,
          ),
          { problemCode: "port-in-use", params: { port: override.port } },
        );
      }
      throw error;
    }
  };

  const stopListening = async () => {
    if (!listening) return;
    listening = null;
    origin = null;
    await close();
  };

  const verify = async (candidate) => {
    try {
      const response = await fetchImpl(
        `${candidate}${HOST_ROUTES.remoteDescriptor.path}`,
        {
          redirect: "error",
          signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        return `${candidate} answered ${response.status}, not this host.`;
      }
      const descriptor = await response.json();
      return descriptor?.hostId === hostId()
        ? null
        : `${candidate} reaches a different Dream host.`;
    } catch (error) {
      return `${candidate} did not answer from this computer (${describeFetchError(error)}).`;
    }
  };

  const apply = async () => {
    checkedAt = now();
    origin = null;
    tried = null;
    problem = null;
    checking = true;
    try {
      const candidate = override.origins[0] ?? null;
      tried = candidate;
      const port = await listenOn();
      if (candidate) {
        const unreachable = await verify(candidate);
        origin = unreachable ? null : candidate;
        if (unreachable) {
          problem = {
            code: "unreachable",
            message: `${unreachable} Check that your reverse proxy forwards ${candidate} to http://127.0.0.1:${port}.`,
            url: null,
            params: { detail: unreachable, origin: candidate, port },
          };
        }
      }
    } catch (error) {
      problem = asProblem(error);
    } finally {
      checking = false;
    }
    return status();
  };

  return {
    status,

    start: () =>
      serially(() => {
        if (retiredConnectorDirectory) {
          try {
            rmSync(retiredConnectorDirectory, { force: true, recursive: true });
          } catch {
            // A file still held open goes on a later start.
          }
        }
        return apply();
      }),

    refresh: () => serially(apply),

    enable: () => serially(refuseLocked),

    disable: () => serially(refuseLocked),

    logout: () => serially(refuseLocked),

    close: () => serially(stopListening),
  };
}

/**
 * Unified Host remote-access factory: uses the proxy override when start-up
 * `--remote-port` options are present, otherwise outbound E2EE Dream Relay.
 *
 * @param {{
 *   override?: Parameters<typeof createProxyRemoteAccess>[0]["override"] | null,
 *   proxy?: Omit<Parameters<typeof createProxyRemoteAccess>[0], "override">,
 *   relay?: Parameters<typeof createRelayRemoteAccess>[0],
 * }} options
 */
export function createRemoteAccess({ override = null, proxy, relay }) {
  if (override) {
    if (!proxy) {
      throw new Error(
        "createRemoteAccess requires `proxy` options when `override` is set.",
      );
    }
    return createProxyRemoteAccess({ ...proxy, override });
  }
  if (!relay) {
    throw new Error(
      "createRemoteAccess requires `relay` options when no override is set.",
    );
  }
  return createRelayRemoteAccess(relay);
}
