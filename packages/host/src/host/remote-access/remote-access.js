import { describeFetchError } from "@dream/protocol/fetch-error.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";

const VERIFY_TIMEOUT_MS = 8_000;

/**
 * A problem the operator can act on: `{ code, message, url, params? }`.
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
 * @param {{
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
  hostId,
  listen,
  close,
  fetchImpl = (...args) => fetch(...args),
  now = () => new Date().toISOString(),
  override,
}) {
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

    start: () => serially(apply),

    refresh: () => serially(apply),

    close: () => serially(stopListening),
  };
}

/**
 * @param {{
 *   override?: Parameters<typeof createProxyRemoteAccess>[0]["override"] | null,
 *   proxy?: Omit<Parameters<typeof createProxyRemoteAccess>[0], "override">,
 * }} options
 */
export function createRemoteAccess({ override = null, proxy }) {
  if (override) {
    if (!override.origins?.length || override.port == null)
      throw new Error("Direct access needs --remote-port and --remote-origin.");
    if (!proxy) {
      throw new Error(
        "createRemoteAccess requires `proxy` options when `override` is set.",
      );
    }
    return createProxyRemoteAccess({ ...proxy, override });
  }
  const status = () => ({
    enabled: false,
    configured: false,
    mode: "off",
    phase: "off",
    address: null,
    origin: null,
    requestedOrigin: null,
    ready: false,
    port: null,
    httpsPort: 443,
    listening: false,
    checkedAt: null,
    lockedBy: null,
    problem: null,
  });
  return {
    status,
    start: async () => status(),
    refresh: async () => status(),
    close: async () => {},
  };
}
