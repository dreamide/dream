// The desktop's home host in another process: the host running on the
// desktop's database, whoever started it, or else one the desktop starts
// (`dream-host serve` with Electron's binary as Node). The desktop keeps its
// workspace, SSH connections and browser; the host process keeps all
// execution. The desktop's API port is an edge listener that verifies the
// host is this desktop's (its database owner and identity) and forwards to
// it.
//
// An independent attachment only disconnects. A session-owned attachment
// manages the lifetime and version of the daemon it launches.

import { watch } from "node:fs";
import path from "node:path";
import {
  API_SESSION_TOKEN_HEADER,
  ensureDaemon,
  findRunningHost,
  HOST_SOCKET_PATH,
  isProxiedHostSocketPath,
  NO_PROCESS_SESSIONS,
  readHostRecord,
  registerBrowserToolCallRoutes,
  registerEndpointProxyRoutes,
  registerHostProxyRoutes,
  registerRoute,
  serveApp,
  startLocalHost,
  startsWithDream,
  stopRunningDaemon,
  verifyPinnedLocalHost,
} from "@dream/host";
import { isStateLockHeld } from "@dream/host/storage";
import { HOST_PROTOCOL_VERSION } from "@dream/protocol/host-protocol.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { upgradeWebSocket } from "@hono/node-server";
import { Hono } from "hono";

/**
 * The desktop edge's forwarding of every `/api/*` path its own routes do
 * not answer to its host: not a host route (the route table does not list
 * it), the edge's catch-all in front of them.
 */
export const EDGE_FORWARD_ROUTE = Object.freeze({
  method: "ALL",
  path: "/api/*",
});

/**
 * The desktop edge's routes, in front of its host: the window's own browser
 * tool calls and SSH hosts, a refusal of the host's shutdown, and every
 * other `/api/*` path and the host socket forwarded to the host. Each is a
 * row of the route table but the forwarding (EDGE_FORWARD_ROUTE).
 * @param {import("hono").Hono} app
 * @param {{
 *   apiToken: string,
 *   onEndpointError: () => void,
 *   resolveEndpoint: () => Promise<unknown>,
 *   resolveRemoteHost: (hostId: string) => unknown,
 *   shutdownMessage: string,
 * }} options
 */
export const registerEdgeRoutes = (
  app,
  {
    apiToken,
    external = false,
    onEndpointError,
    resolveEndpoint,
    resolveRemoteHost,
    shutdownMessage,
  },
) => {
  app.use("/api/*", async (c, next) => {
    if (
      c.req.path !== HOST_SOCKET_PATH &&
      (external || !isProxiedHostSocketPath(c.req.path)) &&
      c.req.header(API_SESSION_TOKEN_HEADER) !== apiToken
    ) {
      return c.text("Unauthorized", 401);
    }
    return next();
  });
  // These calls must execute in the process that owns the browser.
  if (!external) {
    registerBrowserToolCallRoutes(app);
    registerHostProxyRoutes(app, {
      resolveHost: resolveRemoteHost,
      upgradeWebSocket,
    });
  } else {
    app.all("/api/hosts/*", (c) => c.notFound());
    for (const route of Object.values(HOST_ROUTES)) {
      if (route.remote !== "local" || route === HOST_ROUTES.hostShutdown)
        continue;
      app.all(route.path, (c, next) =>
        route === HOST_ROUTES.hostInfo && c.req.method === "GET"
          ? next()
          : c.notFound(),
      );
    }
  }
  registerRoute(app, HOST_ROUTES.hostShutdown, (c) =>
    c.text(shutdownMessage, 409),
  );
  // Everything else, and the host socket, to the host.
  registerEndpointProxyRoutes(app, {
    onEndpointError,
    resolveEndpoint,
    route: EDGE_FORWARD_ROUTE,
    socketRoute: HOST_ROUTES.hostSocket,
    targetPath: (c) =>
      external &&
      c.req.method === "GET" &&
      c.req.path === HOST_ROUTES.hostInfo.path
        ? HOST_ROUTES.remoteDescriptor.path
        : c.req.path,
    upgradeWebSocket,
  });
};

/**
 * The edge to a home host in another process. Only the owner of this
 * desktop's database and identity may be its home host.
 * @param {{
 *   stateDatabasePath: string,
 *   resolveRemoteHost: (hostId: string) => unknown,
 *   getRunDirectory: () => string | null,
 *   rediscover?: () => Promise<string | null>,
 *   start: () => Promise<void | boolean>,
 *   stop?: () => Promise<void>,
 *   shutdownMessage: string,
 *   unavailableMessage: string,
 * }} options
 *   `getRunDirectory`: where the host's run record is now (it can change
 *   when `start` or `rediscover` finds another host). `start`: brings the
 *   host up, or finds it, before the edge listens. `stop`: run when the edge
 *   closes.
 * @returns {import("@dream/host").HomeHost}
 */
function createHostAttachment({
  stateDatabasePath,
  resolveRemoteHost,
  getRunDirectory: currentRunDirectory,
  rediscover,
  start,
  stop = async () => {},
  shutdownMessage,
  unavailableMessage,
}) {
  let identity = null;
  let verified = null;
  let checking = null;
  let server = null;
  let runWatcher = null;
  let watchedRunDirectory = null;

  const invalidateVerified = () => {
    verified = null;
  };

  const watchRunDirectory = (runDirectory) => {
    if (!runDirectory || watchedRunDirectory === runDirectory) return;
    runWatcher?.close();
    runWatcher = null;
    watchedRunDirectory = runDirectory;
    try {
      runWatcher = watch(runDirectory, { persistent: false }, () => {
        verified = null;
      });
      runWatcher.on("error", () => {
        verified = null;
        runWatcher?.close();
        runWatcher = null;
        watchedRunDirectory = null;
      });
    } catch {
      watchedRunDirectory = null;
    }
  };

  const verify = async ({ force = false } = {}) => {
    let runDirectory = currentRunDirectory();
    let record = runDirectory ? readHostRecord(runDirectory) : null;
    if (!record && rediscover) {
      const discovered = await rediscover();
      if (discovered) {
        runDirectory = discovered;
        record = readHostRecord(runDirectory);
      }
    }
    if (!runDirectory || !record) {
      verified = null;
      throw new Error(unavailableMessage);
    }
    if (!force && verified && verified.runDirectory === runDirectory) {
      return verified.endpoint;
    }
    watchRunDirectory(runDirectory);
    const key = JSON.stringify(record);
    if (
      !force &&
      verified?.key === key &&
      verified.runDirectory === runDirectory
    ) {
      return verified.endpoint;
    }
    if (checking?.key === key) return checking.promise;
    const promise = (async () => {
      const result = await verifyPinnedLocalHost({
        expectedIdentity: identity,
        expectedRecordKey: key,
        requireTerminalDiscovery: true,
        runDirectory,
        stateDatabasePath,
        unavailableMessage,
      });
      identity = result.identity;
      verified = { endpoint: result.endpoint, key, runDirectory };
      return result.endpoint;
    })();
    checking = { key, promise };
    try {
      return await promise;
    } finally {
      if (checking?.promise === promise) checking = null;
    }
  };

  return {
    mode: "detached",
    // The host's processes run in its own process: none in the desktop's
    // to stop before its renderer unloads.
    processSessions: NO_PROCESS_SESSIONS,
    // The host process starts its own remote access.
    startRemoteAccess: async () => {},
    async listen({ apiToken, port }) {
      if (server) throw new Error("The desktop edge is already listening.");
      const available = await start();
      if (available !== false) await verify();
      const app = new Hono();
      app.onError((error, c) => {
        c.header("X-Dream-Host-Offline", "1");
        return c.text(error.message, 503);
      });
      registerEdgeRoutes(app, {
        apiToken,
        onEndpointError: invalidateVerified,
        resolveEndpoint: () => verify(),
        resolveRemoteHost,
        shutdownMessage,
      });
      server = await serveApp(app, { hostname: "127.0.0.1", port });
      return server.port;
    },
    async close() {
      runWatcher?.close();
      runWatcher = null;
      watchedRunDirectory = null;
      verified = null;
      const closing = server;
      server = null;
      await closing?.close();
      await stop();
    },
  };
}

/**
 * The desktop's home host: the one running on its database, whoever started
 * it, or else one it starts unless manual start is enabled.
 * @param {{
 *   dataDirectory: string,
 *   stateDatabasePath: string,
 *   resolveRemoteHost: (hostId: string) => unknown,
 *   version: string | null,
 *   clientDirectory: string,
 *   diagnosticsEnabled?: boolean,
 *   independent?: boolean,
 *   replaceDesktopHost?: boolean,
 *   env?: NodeJS.ProcessEnv,
 *   log?: (message: string) => void,
 *   ensure?: typeof ensureDaemon,
 *   find?: typeof findRunningHost,
 *   stopDaemon?: typeof stopRunningDaemon,
 * }} options
 *   `replaceDesktopHost`: replace a leftover desktop-owned host even when its
 *   version matches (used in development, where code edits do not bump the
 *   version).
 * @returns {import("@dream/host").HomeHost}
 */
export function createHomeHostAttachment({
  dataDirectory,
  stateDatabasePath,
  resolveRemoteHost,
  version,
  clientDirectory,
  diagnosticsEnabled = false,
  env = process.env,
  independent = false,
  replaceDesktopHost = env.NODE_ENV === "development",
  log = (message) => console.log(`[host] ${message}`),
  ensure = ensureDaemon,
  find = findRunningHost,
  stopDaemon = stopRunningDaemon,
}) {
  /** @type {{ runDirectory: string, owned: boolean } | null} */
  let current = null;

  /** Starts the desktop's own host. */
  const startOwn = async () => {
    const started = await startLocalHost({
      stateDatabasePath,
      clientDirectory,
      dataDirectory,
      diagnosticsEnabled,
      env,
      ensure,
    });
    const { runDirectory } = started;
    current = { owned: true, runDirectory };
    log(
      `${started.reused ? "Attached to" : "Started"} this desktop's host ${started.record.pid} on 127.0.0.1:${started.record.port}; its log is ${path.join(runDirectory, "host.log")}.`,
    );
  };

  const rediscover = independent
    ? async () => {
        const found = await find(stateDatabasePath, { env });
        if (!found || found.unreachable) return null;
        current = { owned: false, runDirectory: found.runDirectory };
        return found.runDirectory;
      }
    : undefined;

  const start = async () => {
    const found = await find(stateDatabasePath, { env });
    if (found?.unreachable) {
      const who = found.holder
        ? `${found.holder.kind ?? "process"} ${found.holder.pid}`
        : "another process";
      throw new Error(
        `Another Dream host (${who}) is using this desktop's data and cannot be reached from here. Quit it, or run it with \`dream-host serve\` so this desktop can attach to it.`,
      );
    }
    if (independent) {
      if (found) {
        current = { owned: false, runDirectory: found.runDirectory };
      } else if (startsWithDream(stateDatabasePath)) {
        await startOwn();
      } else {
        // Keep the edge available for remote hosts and for a later local start
        // (whether started from Host Manager or an external `dream-host serve`).
        current = null;
        return false;
      }
      return true;
    }
    if (found?.owner === "desktop") {
      // A desktop's own host, left by one that did not stop it (a crash, or
      // an interrupted dev run): still the desktop's to manage, and it must
      // run this desktop's code and protocol.
      const differentVersion = Boolean(
        version && found.record.version !== version,
      );
      const differentProtocol =
        found.record.hostProtocolVersion !== HOST_PROTOCOL_VERSION;
      if (replaceDesktopHost || differentVersion || differentProtocol) {
        log(
          differentProtocol
            ? `Replacing the desktop's host of protocol ${found.record.hostProtocolVersion ?? "(unknown)"}.`
            : differentVersion
              ? `Replacing the desktop's host of version ${found.record.version ?? "(unknown)"}.`
              : `Replacing this desktop's leftover host ${found.record.pid}.`,
        );
        await stopDaemon(found.runDirectory);
        await startOwn();
        return;
      }
      current = { owned: true, runDirectory: found.runDirectory };
      log(`Attached to this desktop's host ${found.record.pid}.`);
      return;
    }
    if (found) {
      current = { owned: false, runDirectory: found.runDirectory };
      log(
        `Attached to the host ${found.record.pid} started with dream-host; it keeps running when Dream quits.`,
      );
      return;
    }
    await startOwn();
  };

  return createHostAttachment({
    getRunDirectory: () => current?.runDirectory ?? null,
    rediscover,
    resolveRemoteHost,
    shutdownMessage: "Start the local host in Dream Host Manager.",
    start,
    async stop() {
      if (independent || !current?.owned) return;
      const result = await stopDaemon(current.runDirectory);
      if (result.running) log(`The host ${result.pid} did not stop.`);
    },
    stateDatabasePath,
    unavailableMessage:
      "The local host is offline. Start it in Dream Host Manager.",
  });
}

/**
 * The desktop's home host in another process, or a host in this process
 * when it cannot start and nothing else holds the data. `mode` says which
 * serves now: `detached`, then `in-process` after a fallback.
 * @param {{
 *   attached: import("@dream/host").HomeHost,
 *   createInProcess: () => import("@dream/host").HomeHost,
 *   fallBack: boolean,
 *   stateDatabasePath: string,
 *   isHeld?: (stateDatabasePath: string) => boolean,
 *   log?: (message: string, error?: unknown) => void,
 * }} options
 *   `fallBack`: false when the mode was asked for explicitly; a failure is
 *   then the launch's failure.
 * @returns {import("@dream/host").HomeHost}
 */
export function withInProcessFallback({
  attached,
  createInProcess,
  fallBack,
  stateDatabasePath,
  isHeld = isStateLockHeld,
  log = (message, error) => console.error(`[host] ${message}`, error ?? ""),
}) {
  let active = attached;
  /** @type {"detached" | "in-process"} */
  let mode = "detached";
  return {
    get mode() {
      return mode;
    },
    // One object for the host's life (main.js reads it once), forwarding to
    // whichever host serves.
    processSessions: {
      hasActiveSessions: () => active.processSessions.hasActiveSessions(),
      stopAllProcesses: () => active.processSessions.stopAllProcesses(),
    },
    startRemoteAccess: () => active.startRemoteAccess(),
    async listen(options) {
      try {
        return await attached.listen(options);
      } catch (error) {
        if (!fallBack) throw error;
        // Whatever started is stopped, so its lock is free for this one.
        await attached.close().catch(() => {});
        if (isHeld(stateDatabasePath)) throw error;
        log(
          "The host could not start in its own process; running it in this one.",
          error,
        );
        active = createInProcess();
        mode = "in-process";
        return active.listen(options);
      }
    },
    close: () => active.close(),
  };
}
