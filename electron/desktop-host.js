// The desktop's home host in another process: the host running on the
// desktop's database, whoever started it, or else one the desktop starts
// (`dream-host serve` with Electron's binary as Node). The desktop keeps its
// workspace, SSH connections and browser; the host process keeps all
// execution. The desktop's API port is an edge listener that verifies the
// host is this desktop's (its database owner and identity) and forwards to
// it.
//
// The desktop manages only its own process: a host a desktop started
// (`--owner desktop`) is stopped when the desktop quits, and replaced when
// it runs another version or in development (where edits do not bump the
// version); a host the user started is attached to and left running.

import { existsSync, watch } from "node:fs";
import path from "node:path";
import {
  API_SESSION_TOKEN_HEADER,
  ensureDaemon,
  getHostHome,
  getRunDirectory,
  HOST_IDENTITY_FILE,
  HOST_SOCKET_PATH,
  hostOptionFlags,
  isProxiedHostSocketPath,
  loadHostIdentity,
  NO_PROCESS_SESSIONS,
  probeDaemon,
  readHostRecord,
  registerBrowserToolCallRoutes,
  registerEndpointProxyRoutes,
  registerHostProxyRoutes,
  registerRoute,
  serveApp,
  stopRunningDaemon,
} from "@dream/host";
import { isStateLockHeld, readStateLockRecord } from "@dream/host/storage";
import {
  HOST_PROTOCOL_VERSION,
  SUPPORTED_HOST_PROTOCOLS,
} from "@dream/protocol/host-protocol.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import {
  hostProtocolProblem,
  matchesPinnedIdentity,
  requestHostInfo,
} from "@dream/protocol/host-verification.js";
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
    onEndpointError,
    resolveEndpoint,
    resolveRemoteHost,
    shutdownMessage,
  },
) => {
  app.use("/api/*", async (c, next) => {
    if (
      c.req.path !== HOST_SOCKET_PATH &&
      !isProxiedHostSocketPath(c.req.path) &&
      c.req.header(API_SESSION_TOKEN_HEADER) !== apiToken
    ) {
      return c.text("Unauthorized", 401);
    }
    return next();
  });
  // These calls must execute in the process that owns the browser.
  registerBrowserToolCallRoutes(app);
  registerHostProxyRoutes(app, {
    resolveHost: resolveRemoteHost,
    upgradeWebSocket,
  });
  registerRoute(app, HOST_ROUTES.hostShutdown, (c) =>
    c.text(shutdownMessage, 409),
  );
  // Everything else, and the host socket, to the host.
  registerEndpointProxyRoutes(app, {
    onEndpointError,
    resolveEndpoint,
    route: EDGE_FORWARD_ROUTE,
    socketRoute: HOST_ROUTES.hostSocket,
    targetPath: (c) => c.req.path,
    upgradeWebSocket,
  });
};

/** The host home of the desktop's own host, beside its database. */
export const childHostHome = (stateDatabasePath) => `${stateDatabasePath}.host`;

const probeAnyProtocol = (runDirectory) =>
  probeDaemon(runDirectory, { protocolVersion: null });

const fallbackRunDirectories = (home) => {
  const directories = [getRunDirectory(home, HOST_PROTOCOL_VERSION)];
  for (
    let protocol = SUPPORTED_HOST_PROTOCOLS.max;
    protocol >= SUPPORTED_HOST_PROTOCOLS.min;
    protocol -= 1
  ) {
    directories.push(getRunDirectory(home, protocol));
  }
  return directories;
};

/**
 * The host running on `stateDatabasePath`, found from the database alone:
 * its state lock's record names its run directory (`dream-host serve`
 * writes it). A host from before that record named it is looked for where
 * hosts used to run: the default host home and the desktop's own.
 *
 * Resolves with null when no host holds the database; with
 * `{ unreachable: true, holder }` when one does that cannot be reached here
 * (the host inside another desktop's process); otherwise with where it runs
 * and who started it.
 * @param {string} stateDatabasePath
 * @param {{ env?: NodeJS.ProcessEnv, probe?: (runDirectory: string) => Promise<any> }} [options]
 */
export async function findRunningHost(
  stateDatabasePath,
  { env = process.env, probe = probeAnyProtocol } = {},
) {
  if (!isStateLockHeld(stateDatabasePath)) return null;
  const holder = readStateLockRecord(stateDatabasePath);
  const candidates = [
    holder?.runDirectory,
    ...fallbackRunDirectories(childHostHome(stateDatabasePath)),
    ...fallbackRunDirectories(path.resolve(getHostHome(env))),
  ].filter(
    (candidate, index, all) => candidate && all.indexOf(candidate) === index,
  );
  for (const runDirectory of candidates) {
    const record = await probe(runDirectory);
    if (!record || (holder && record.pid !== holder.pid)) continue;
    const owner =
      record.owner ??
      holder?.owner ??
      (holder?.kind === "desktop" ? "desktop" : "user");
    return { owner, record, runDirectory };
  }
  return { holder, unreachable: true };
}

/**
 * The edge to a home host in another process. Only the owner of this
 * desktop's database and identity may be its home host.
 * @param {{
 *   dataDirectory: string,
 *   stateDatabasePath: string,
 *   resolveRemoteHost: (hostId: string) => unknown,
 *   getRunDirectory: () => string | null,
 *   start: () => Promise<void>,
 *   stop?: () => Promise<void>,
 *   shutdownMessage: string,
 *   unavailableMessage: string,
 * }} options
 *   `getRunDirectory`: where the host's run record is now (it can change
 *   when `start` finds another host). `start`: brings the host up, or
 *   finds it, before the edge listens. `stop`: run when the edge closes.
 * @returns {import("@dream/host").HomeHost}
 */
function createHostAttachment({
  dataDirectory,
  stateDatabasePath,
  resolveRemoteHost,
  getRunDirectory: currentRunDirectory,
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
    const runDirectory = currentRunDirectory();
    if (!runDirectory) {
      verified = null;
      throw new Error(unavailableMessage);
    }
    if (!force && verified && verified.runDirectory === runDirectory) {
      return verified.endpoint;
    }
    watchRunDirectory(runDirectory);
    const record = readHostRecord(runDirectory);
    if (!record) {
      verified = null;
      throw new Error(unavailableMessage);
    }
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
      const running = await probeAnyProtocol(runDirectory);
      if (!running || JSON.stringify(running) !== key) {
        throw new Error(unavailableMessage);
      }
      const holder = readStateLockRecord(stateDatabasePath);
      if (!holder) {
        throw new Error(
          "The host does not own this desktop's state database. Check its --data-dir and --database options.",
        );
      }
      if (holder.pid !== running.pid) {
        throw new Error(
          "The host uses a different state database. Start it with this desktop's --data-dir and --database.",
        );
      }
      if (!existsSync(path.join(dataDirectory, HOST_IDENTITY_FILE))) {
        throw new Error(
          "The desktop's host identity is missing. Attach to the host using the original desktop data directory.",
        );
      }
      // Pin before awaiting the descriptor: concurrent requests during a
      // restart must all compare against the same local identity.
      identity ??= loadHostIdentity(dataDirectory);
      const expected = identity;
      const endpoint = {
        baseUrl: `http://127.0.0.1:${running.port}`,
        token: running.token,
      };
      const response = await requestHostInfo({
        baseUrl: endpoint.baseUrl,
        headers: { [API_SESSION_TOKEN_HEADER]: endpoint.token },
      });
      if (!response.ok) throw new Error("The host refused attachment.");
      const info = await response.json();
      const problem = hostProtocolProblem(info.hostProtocolVersion);
      if (problem) throw new Error(problem);
      if (!info.capabilities?.includes("terminal-discovery")) {
        throw new Error(
          "Update and restart the host before attaching this desktop; it does not support terminal discovery.",
        );
      }
      // Stricter than a route's pin: the local identity always has a
      // fingerprint, and the process and public key must match as well.
      if (
        info.pid !== running.pid ||
        !matchesPinnedIdentity(expected, info) ||
        info.publicKey !== expected.publicKey
      ) {
        throw new Error(
          "The host is a different host. Restore the original host data and identity before attaching.",
        );
      }
      identity = expected;
      verified = { endpoint, key, runDirectory };
      return endpoint;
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
      await start();
      await verify();
      const app = new Hono();
      app.onError((error, c) => c.text(error.message, 503));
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
 * it, or else one it starts. Stops at close only a host a desktop started.
 * @param {{
 *   dataDirectory: string,
 *   stateDatabasePath: string,
 *   resolveRemoteHost: (hostId: string) => unknown,
 *   version: string | null,
 *   clientDirectory: string,
 *   diagnosticsEnabled?: boolean,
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
  replaceDesktopHost = env.NODE_ENV === "development",
  log = (message) => console.log(`[host] ${message}`),
  ensure = ensureDaemon,
  find = findRunningHost,
  stopDaemon = stopRunningDaemon,
}) {
  const home = childHostHome(stateDatabasePath);
  /** @type {{ runDirectory: string, owned: boolean } | null} */
  let current = null;

  /** Starts the desktop's own host. */
  const startOwn = async () => {
    const runDirectory = getRunDirectory(home, HOST_PROTOCOL_VERSION);
    let started;
    try {
      started = await ensure({
        // The window's own binary runs the host as Node.
        env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
        flags: hostOptionFlags({
          clientDir: clientDirectory,
          database: stateDatabasePath,
          dataDir: dataDirectory,
          diagnostics: diagnosticsEnabled,
          owner: "desktop",
        }),
        home,
        runDirectory,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(error?.log ? `${message} See ${error.log}.` : message);
    }
    current = { owned: true, runDirectory };
    log(
      `${started.reused ? "Attached to" : "Started"} this desktop's host ${started.record.pid} on 127.0.0.1:${started.record.port}; its log is ${path.join(runDirectory, "host.log")}.`,
    );
  };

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
    dataDirectory,
    getRunDirectory: () => current?.runDirectory ?? null,
    resolveRemoteHost,
    shutdownMessage: "Restart Dream to start its host again.",
    async start() {
      await start();
    },
    async stop() {
      if (!current?.owned) return;
      const result = await stopDaemon(current.runDirectory);
      if (result.running) log(`The host ${result.pid} did not stop.`);
    },
    stateDatabasePath,
    unavailableMessage:
      "This desktop's host is not running. Restart Dream to start it again.",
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
