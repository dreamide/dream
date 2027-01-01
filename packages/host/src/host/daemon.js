// The host's command line: `dream-host`, the standard way to run Dream's
// host outside a window. The desktop starts its own Host with ensure.
//
//   serve    Run the host in the foreground.
//   ensure   Reuse the host running for this home and protocol, or start
//            `serve` detached; print {pid, port, token, ...} as one JSON
//            line. The only command that prints the token.
//   status   Print whether a host is running (no token); exit 3 if not.
//   stop     Ask the running host to shut down.
//   service  Install or uninstall the Linux user service.
//   version  Print the runtime's version and update contract.
//   help     The commands and every option.
//   remote, pair, devices, revoke
//            Remote access and paired devices (remote-cli.js).
//
// Every option the host starts with is in host/options.js, as a flag and an
// environment variable. Flags take precedence over variables and defaults.
// With a direct listener, `serve --pair` also creates a pairing code.
import { spawn } from "node:child_process";
import { closeSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runServiceCommand } from "@dream/linux-service";
import { HOST_PROTOCOL_VERSION } from "@dream/protocol/host-protocol.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { requestHostInfo } from "@dream/protocol/host-verification.js";
import {
  API_SESSION_TOKEN_HEADER,
  createApiSessionToken,
} from "../api/shared/session-token.js";
import { hostBuildId } from "./build-id.js";
import { createDaemonEnvironment } from "./daemon-environment.js";
import { createIdleMonitor } from "./idle-monitor.js";
import {
  HostOptionError,
  hostParseArgsOptions,
  passHostFlags,
  renderHostOptionsHelp,
  resolveHostOptions,
} from "./options.js";
import { REMOTE_COMMANDS, runRemoteCommand } from "./remote-cli.js";
import {
  acquireStartLock,
  ensurePrivateDirectory,
  getRunDirectory,
  isProcessAlive,
  openHostLog,
  readHostRecord,
  removeHostRecord,
  writeHostRecord,
} from "./run-directory.js";
import { runtimeContract } from "./runtime-contract.js";

const CLI_ENTRY = fileURLToPath(new URL("./dream-host.js", import.meta.url));
// The first start after an update can be slow: antivirus scans the new files.
// Shorter than the start lock's staleness (acquireStartLock).
const START_TIMEOUT_MS = 50_000;
const STOP_TIMEOUT_MS = 10_000;
const POLL_MS = 100;

export const EXIT_NOT_RUNNING = 3;

// The runtime has the Host version built in (scripts/build-runtime.mjs);
// otherwise it is this package's.
/* global __DREAM_HOST_VERSION__ */
const readAppVersion = () => {
  if (typeof __DREAM_HOST_VERSION__ === "string") {
    return __DREAM_HOST_VERSION__;
  }
  try {
    return JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ).version;
  } catch {
    return null;
  }
};

/**
 * The running daemon at `runDirectory`, verified by asking it, or null. A
 * record whose process is gone or that does not answer is ignored. By default
 * requires this runtime's own protocol version; pass `{ protocolVersion: null }`
 * to accept a daemon speaking another protocol (still verified against its
 * record's PID and protocol version). Pass `{ withInfo: true }` to receive
 * `{ info, record }` from the same `/api/host-info` round-trip.
 * @param {string} runDirectory
 * @param {{ protocolVersion?: number | null, withInfo?: boolean }} [options]
 */
export async function probeDaemon(
  runDirectory,
  { protocolVersion = HOST_PROTOCOL_VERSION, withInfo = false } = {},
) {
  const record = readHostRecord(runDirectory);
  if (!record || !isProcessAlive(record.pid)) return null;
  try {
    const response = await requestHostInfo({
      baseUrl: `http://127.0.0.1:${record.port}`,
      headers: { [API_SESSION_TOKEN_HEADER]: record.token },
    });
    if (!response.ok) return null;
    const info = await response.json();
    if (info?.pid !== record.pid) return null;
    // This runtime's own protocol by default, not hostProtocolProblem's
    // supported range: `ensure` reuses only a daemon that speaks what it
    // would start. Callers inspecting or stopping a daemon from another
    // protocol pass `protocolVersion: null`.
    const expectedProtocol =
      protocolVersion === null ? record.hostProtocolVersion : protocolVersion;
    if (
      expectedProtocol != null &&
      info?.hostProtocolVersion !== expectedProtocol
    ) {
      return null;
    }
    return withInfo ? { info, record } : record;
  } catch {
    return null;
  }
}

const describe = (record, { withToken = false } = {}) => ({
  remotePort: record.remotePort ?? null,
  fingerprint: record.fingerprint ?? null,
  hostId: record.hostId ?? null,
  hostProtocolVersion: record.hostProtocolVersion,
  pid: record.pid,
  port: record.port,
  startedAt: record.startedAt,
  ...(withToken ? { token: record.token } : {}),
  version: record.version,
});

const waitForDaemon = async (runDirectory, { pid, child } = {}) => {
  let exited = false;
  let spawnError;
  child?.once("error", (error) => {
    spawnError = error;
  });
  child?.once("exit", () => {
    exited = true;
  });
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const record = await probeDaemon(runDirectory);
    if (spawnError) throw new DaemonStartError(spawnError.message);
    if (record && (pid === undefined || record.pid === pid)) return record;
    if (exited) return null;
    await sleep(POLL_MS);
  }
  return null;
};

/** Thrown by ensureDaemon when no host could be started. */
export class DaemonStartError extends Error {
  /** @param {string} message @param {string | null} [log] */
  constructor(message, log = null) {
    super(message);
    this.name = "DaemonStartError";
    this.log = log;
  }
}

/**
 * The running host of `home`, or one started detached with `flags`: reuses
 * the one this protocol's run record names, and otherwise starts `serve`.
 * Resolves with its run record (token included) and whether it was already
 * running.
 *
 * `env` is the started host's environment as well as the lookup's, so an
 * option set by an environment variable reaches it as one.
 * @param {{
 *   home: string,
 *   runDirectory?: string,
 *   flags?: string[],
 *   env?: NodeJS.ProcessEnv,
 * }} options
 *   `flags`: host options as flags (host/options.js `hostOptionFlags`).
 * @returns {Promise<{ record: any, reused: boolean }>}
 */
export async function ensureDaemon({
  home,
  runDirectory = getRunDirectory(home, HOST_PROTOCOL_VERSION),
  flags = [],
  env = process.env,
}) {
  ensurePrivateDirectory(runDirectory);
  const running = await probeDaemon(runDirectory);
  if (running) return { record: running, reused: true };

  const release = acquireStartLock(runDirectory);
  if (!release) {
    // Another launcher is starting one; use it.
    const started = await waitForDaemon(runDirectory);
    if (!started) {
      throw new DaemonStartError(
        "Another launcher is starting the host; timed out.",
      );
    }
    return { record: started, reused: true };
  }

  try {
    const logFd = openHostLog(runDirectory);
    const withoutHome = flags.filter(
      (flag, index) => flag !== "--home" && flags[index - 1] !== "--home",
    );
    const executable =
      process.platform === "win32" && process.versions.electron
        ? path.join(path.dirname(process.execPath), "dream-host.exe")
        : process.execPath;
    const child = spawn(
      executable,
      [CLI_ENTRY, "serve", "--home", home, ...withoutHome],
      {
        cwd: home,
        detached: true,
        env: {
          ...createDaemonEnvironment(env),
          DREAM_HOST_LAUNCHER: "detached",
          // Run by Electron's binary (the desktop's own host), the host
          // must run as Node too.
          ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
        },
        stdio: ["ignore", logFd, logFd],
        windowsHide: true,
      },
    );
    closeSync(logFd);
    child.unref();

    const started = await waitForDaemon(runDirectory, {
      child,
      pid: child.pid,
    });
    if (!started) {
      // Left running, it would take the database once it is ready and block
      // the next attempt.
      child.kill();
      throw new DaemonStartError(
        "The host did not start.",
        path.join(runDirectory, "host.log"),
      );
    }
    return { record: started, reused: false };
  } finally {
    release();
  }
}

async function ensure({ home, runDirectory, values, env, write }) {
  try {
    const { record, reused } = await ensureDaemon({
      env,
      flags: passHostFlags(values),
      home,
      runDirectory,
    });
    write({ ...describe(record, { withToken: true }), reused });
    return 0;
  } catch (error) {
    if (!(error instanceof DaemonStartError)) throw error;
    write({
      error: error.message,
      ...(error.log ? { log: error.log } : {}),
    });
    return 1;
  }
}

/** The remote access a host was started with (`--remote-port`), or null. */
const remoteOverride = ({ options, from }) =>
  options.remotePort === null
    ? null
    : {
        origins: options.remoteOrigins,
        port: options.remotePort,
        sources: Object.fromEntries(
          ["remotePort", "remoteOrigins", "trustForwardedHost"]
            .filter((name) => from[name])
            .map((name) => [name, from[name]]),
        ),
        trustForwardedHost: options.trustForwardedHost,
      };

async function serve({ runDirectory, values, log, resolved }) {
  if (await probeDaemon(runDirectory)) {
    log(`A host is already running for protocol ${HOST_PROTOCOL_VERSION}.`);
    return 1;
  }

  // Electron's binary running this as Node (the desktop's own host): what
  // the host starts (terminals, agents, an Electron app typed into a
  // terminal) must run as itself.
  delete process.env.ELECTRON_RUN_AS_NODE;
  const launcher = process.env.DREAM_HOST_LAUNCHER;
  delete process.env.DREAM_HOST_LAUNCHER;

  const { options } = resolved;
  ensurePrivateDirectory(options.dataDir);

  const version = readAppVersion();
  const buildId =
    options.owner === "desktop" && typeof __DREAM_HOST_VERSION__ !== "string"
      ? await hostBuildId().catch(() => null)
      : null;
  const { createHost } = await import("./index.js");
  const lifecycle = { idleTimeout: options.idleTimeout };
  let stopping = false;
  let monitor;
  const host = createHost({
    // What runs it, named in its state lock: a desktop's own host says so,
    // so a second host can tell the user which app has the data, and the
    // record says where this host's run record is.
    kind: options.owner === "desktop" ? "desktop" : "daemon",
    lockDetails: { owner: options.owner, runDirectory },
    diagnosticsEnabled: options.diagnostics,
    // `dream-host stop`: a clean shutdown over the local API.
    onShutdownRequest: (reason) => void shutdown(reason),
    lifecycle,
    dataDirectory: options.dataDir,
    stateDatabasePath: options.database,
    remoteOverride: remoteOverride(resolved),
    trackActivity: true,
    buildId,
    version,
  });
  const token = createApiSessionToken();
  const port = await host.listen({ apiToken: token, port: options.port });

  const access = await host.startRemoteAccess();
  if (access.phase !== "off") {
    const transport =
      access.listening && access.port
        ? `127.0.0.1:${access.port}`
        : "not listening";
    const where = [
      transport,
      access.lockedBy ? `set by ${access.lockedBy.join(", ")}` : null,
    ]
      .filter(Boolean)
      .join(", ");
    log(
      access.phase === "ready"
        ? `Remote access ready at ${access.address} (${where}).`
        : `Remote access is on but not ready (${where}): ${access.problem?.message ?? "there is no public address to check."}`,
    );
  }
  const remote = access.listening && access.port ? { port: access.port } : null;

  const { fingerprint, hostId } = host.getHostDescriptor();
  writeHostRecord(runDirectory, {
    buildId,
    idleTimeout: options.idleTimeout,
    fingerprint,
    hostId,
    hostProtocolVersion: HOST_PROTOCOL_VERSION,
    owner: options.owner,
    pid: process.pid,
    port,
    remotePort: remote?.port ?? null,
    startedAt: new Date().toISOString(),
    token,
    version,
  });
  log(
    `Dream host ${version ?? "(unknown version)"} (protocol ${HOST_PROTOCOL_VERSION}, ${hostId}) listening on 127.0.0.1:${port}, data in ${options.dataDir}.`,
  );

  // `--pair`: what a headless machine would run next, done at once.
  if (values.pair) {
    if (remote) {
      await runRemoteCommand({
        args: [],
        name: "pair",
        print: (line) => process.stdout.write(`${line}\n`),
        record: { port, token },
        values,
        write: (value) => process.stdout.write(`${JSON.stringify(value)}\n`),
      }).catch((error) => log(`Could not create a pairing: ${error.message}`));
    } else if (access.phase !== "off") {
      log("Pairing skipped because the remote listener did not start.");
    } else {
      log(
        "Remote access is off. Start the Host with --remote-port and --remote-origin behind your HTTPS proxy.",
      );
    }
  }

  async function shutdown(reason) {
    if (stopping) return;
    stopping = true;
    log(`Shutting down (${reason}).`);
    monitor?.stop();
    // Unlist first, so no launcher reuses a daemon that is going away.
    removeHostRecord(runDirectory, process.pid);
    let exitCode = 0;
    try {
      await host.close();
      if (reason === "restart") {
        if (launcher === "systemd") {
          // The generated unit restarts only on non-zero exit.
          exitCode = 75;
        } else {
          // Reuse the launcher's flags and environment, never arguments
          // from the device. Release the database and ports before launch.
          await ensureDaemon({
            // Even an initially auto-assigned listener must stay at the
            // address the reverse proxy is forwarding to.
            flags: passHostFlags(
              options.remotePort === 0 && remote
                ? { ...values, "remote-port": remote.port }
                : values,
            ),
            home: options.home,
            runDirectory,
          });
        }
      }
    } catch (error) {
      log(`Host ${reason} failed: ${error.message}`);
      exitCode = 1;
    } finally {
      process.exit(exitCode);
    }
  }

  monitor = createIdleMonitor({
    isBusy: host.isBusy,
    onIdle: () => void shutdown("idle"),
    timeoutMs: options.idleTimeout * 1000,
  });
  monitor.start();
  if (launcher === "detached" || launcher === "systemd") {
    lifecycle.request = (action) => {
      if (stopping || !lifecycle.request) return false;
      delete lifecycle.request;
      // Acknowledge the request before closing the listener.
      setTimeout(() => void shutdown(action), 0);
      return true;
    };
  }
  if (monitor.enabled) {
    log(`Idle shutdown after ${options.idleTimeout}s.`);
  }

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => void shutdown(signal));
  }

  // Runs until shutdown exits the process.
  return new Promise(() => {});
}

/**
 * Stops the running daemon of `runDirectory`; resolves with what happened.
 * It is asked first (it closes, flushing its writes and releasing its lock);
 * only one that does not exit in time is signalled, which on Windows ends
 * it at once.
 */
export const stopRunningDaemon = async (
  runDirectory,
  { protocolVersion = null, expectedToken = null } = {},
) => {
  const running = await probeDaemon(runDirectory, { protocolVersion });
  if (!running) return { running: false, stopped: false };
  if (expectedToken && expectedToken !== running.token)
    throw new Error("The host changed. Try again.");
  const waitForExit = async (ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline && isProcessAlive(running.pid)) {
      await sleep(POLL_MS);
    }
    return !isProcessAlive(running.pid);
  };
  let clean = false;
  try {
    const response = await fetch(
      `http://127.0.0.1:${running.port}${HOST_ROUTES.hostShutdown.path}`,
      {
        headers: { [API_SESSION_TOKEN_HEADER]: running.token },
        method: HOST_ROUTES.hostShutdown.method,
        signal: AbortSignal.timeout(5_000),
      },
    );
    clean = response.ok && (await waitForExit(STOP_TIMEOUT_MS));
  } catch {
    // An older daemon without the route, or one not answering.
  }
  if (!clean && isProcessAlive(running.pid)) {
    process.kill(running.pid, "SIGTERM");
    await waitForExit(STOP_TIMEOUT_MS);
  }
  const stopped = !isProcessAlive(running.pid);
  return { clean, pid: running.pid, running: !stopped, stopped };
};

async function stop({ runDirectory, write }) {
  const result = await stopRunningDaemon(runDirectory);
  write(result);
  if (!result.pid) return EXIT_NOT_RUNNING;
  return result.stopped ? 0 : 1;
}

async function status({ runDirectory, write }) {
  const running = await probeDaemon(runDirectory, { protocolVersion: null });
  if (!running) {
    write({ running: false });
    return EXIT_NOT_RUNNING;
  }
  write({ running: true, ...describe(running) });
  return 0;
}

/** Prints the runtime's version and protocol (a smoke test after install). */
async function version({ write }) {
  write({
    hostProtocolVersion: HOST_PROTOCOL_VERSION,
    runtime: runtimeContract(),
    version: readAppVersion(),
  });
  return 0;
}

const COMMAND_SUMMARY = `Usage: dream-host <command> [options]

Commands:
  serve       Run the host in the foreground (--pair: print a pairing code)
  ensure      Reuse the running host, or start one in the background
  status      Whether a host is running (exit 3 if not)
  stop        Stop the running host
  service     Linux user service: install [--dry-run], uninstall
  version     The runtime's version and update contract
  remote      Show direct access status or check the configured public origin
  pair        A pairing code [--scopes view,operate,manage] [--name name]
              (--app and the token flags: a code an app exchanges for a token)
  devices     Paired devices; revoke <id> ends one
  token       App tokens: create [--name n] [--scopes ...] [--reach all|own|ids]
              [--ceiling mode] [--origins ...] [--expires date], list, revoke <id>
  help        This text

Options (each also an environment variable; a flag wins):
`;

const help = async ({ stdout }) => {
  stdout.write(`${COMMAND_SUMMARY}${renderHostOptionsHelp()}\n`);
  return 0;
};

const COMMANDS = { ensure, help, serve, status, stop, version };

/** A remote-access command, against the running daemon (remote-cli.js). */
const remoteCommand =
  (name) =>
  async ({ args, env, runDirectory, values, write, stdout }) =>
    runRemoteCommand({
      args,
      env,
      name,
      print: (line) => stdout.write(`${line}\n`),
      record: await probeDaemon(runDirectory),
      values,
      write,
    });
for (const name of REMOTE_COMMANDS) COMMANDS[name] = remoteCommand(name);

/**
 * Runs one command. Resolves with the exit code (`serve` never resolves).
 * @param {string[]} argv
 */
export async function runDaemonCli(
  argv,
  { env = process.env, stdout = process.stdout, stderr = process.stderr } = {},
) {
  if (argv[0] === "service") {
    return runServiceCommand(CLI_ENTRY, argv.slice(1), {
      stdout,
      stderr,
    });
  }
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      args: argv,
      options: {
        ...hostParseArgsOptions(),
        help: { type: "boolean" },
        pair: { type: "boolean" },
        // App tokens and app pairings (remote-cli.js).
        app: { type: "boolean" },
        ceiling: { type: "string" },
        expires: { type: "string" },
        origins: { type: "string" },
        reach: { type: "string" },
        // Remote access commands (remote-cli.js).
        relay: { type: "string" },
        key: { type: "string" },
        json: { type: "boolean" },
        name: { type: "string" },
        scopes: { type: "string" },
      },
    });
  } catch (error) {
    stderr.write(
      `${error.message}\nRun \`dream-host help\` for the options.\n`,
    );
    return 2;
  }

  const [requested, ...args] = parsed.positionals;
  const name = parsed.values.help ? "help" : requested;
  if (
    parsed.values.relay !== undefined ||
    parsed.values.key !== undefined ||
    (name === "remote" &&
      ["on", "off", "enable", "disable", "logout"].includes(args[0]))
  ) {
    stderr.write(
      "Dream Relay has been retired. Use --remote-port and --remote-origin behind your own HTTPS proxy.\n",
    );
    return 2;
  }
  const command = COMMANDS[name];
  if (!command) {
    stderr.write(
      name === "login"
        ? "Dream Relay has been retired. Use --remote-port and --remote-origin behind your own HTTPS proxy.\n"
        : COMMAND_SUMMARY.split("\n\nOptions")[0].concat("\n"),
    );
    return 2;
  }

  let resolved;
  try {
    resolved = resolveHostOptions({
      env,
      values: parsed.values,
      starting: name === "serve" || name === "ensure",
    });
  } catch (error) {
    if (!(error instanceof HostOptionError)) throw error;
    stderr.write(`${error.message}\n`);
    return 2;
  }

  const home = resolved.options.home;
  let runDirectory = getRunDirectory(home, HOST_PROTOCOL_VERSION);
  const needsCurrentHost = REMOTE_COMMANDS.includes(name);
  if (
    (needsCurrentHost || name === "status" || name === "stop") &&
    !(await probeDaemon(runDirectory))
  ) {
    for (let protocol = HOST_PROTOCOL_VERSION - 1; protocol >= 1; protocol--) {
      const legacy = getRunDirectory(home, protocol);
      if (await probeDaemon(legacy, { protocolVersion: protocol })) {
        if (needsCurrentHost) {
          stderr.write(
            `A Host running protocol ${protocol} needs an upgrade. Finish active work, run dream-host stop, then restart with this version and the same data directory.\n`,
          );
          return 1;
        }
        runDirectory = legacy;
        break;
      }
    }
  }
  if (name !== "version" && name !== "help") {
    ensurePrivateDirectory(runDirectory);
  }

  try {
    return await command({
      args,
      env,
      home,
      stdout,
      log: (line) => stdout.write(`[dream-host] ${line}\n`),
      resolved,
      runDirectory,
      values: parsed.values,
      write: (value) => stdout.write(`${JSON.stringify(value)}\n`),
    });
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : error}\n`);
    return 1;
  }
}
