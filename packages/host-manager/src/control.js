// Only the main process reads daemon records or knows the launch credential.
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import {
  childHostHome,
  findRunningHost,
  getRunDirectory,
  HOST_VERSION,
  hostBuildId,
  setStartsWithDream,
  startLocalHost,
  startsWithDream,
  stopRunningDaemon,
  verifyPinnedLocalHost,
} from "@dream/host";
import { HOST_PROTOCOL_VERSION } from "@dream/protocol/host-protocol.js";

const DEFAULT_RUNTIME = {
  findRunningHost,
  setStartsWithDream,
  startLocalHost,
  startsWithDream,
  stopRunningDaemon,
  verifyPinnedLocalHost,
};

// Only read a bounded tail of the desktop's log. Never accept a path from IPC.
async function logTail(file) {
  const before = await lstat(file);
  if (!before.isFile()) return "";
  const handle = await open(
    file,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino)
      return "";
    const { size } = stat;
    const length = Math.min(size, 16_384);
    const { buffer, bytesRead } = await handle.read(
      Buffer.alloc(length),
      0,
      length,
      size - length,
    );
    const lines = buffer.toString("utf8", 0, bytesRead).split("\n");
    if (size > length) lines.shift();
    return lines
      .slice(-100)
      .map((line) =>
        /bearer\s|authorization|cookie|token|password|secret|api[_-]?key|pairing code|"code"\s*:|private key|dapp\.|sk-[\w-]{10}|gh[oprsu]_|AIza[\w-]{15}|xox\w-|:\/\/[^/\s]+@|[?&](?:code|key)=|^[\w+/=-]{48,}$/i.test(
          line.trim(),
        )
          ? "[redacted]"
          : line,
      )
      .join("\n");
  } finally {
    await handle.close();
  }
}

export function localHostControl(
  options,
  { confirmStop, showLog },
  runtime = DEFAULT_RUNTIME,
) {
  const hostRuntime = { ...DEFAULT_RUNTIME, ...runtime };
  const database = options.stateDatabasePath;

  const bundledLog = path.join(
    getRunDirectory(childHostHome(database), HOST_PROTOCOL_VERSION),
    "host.log",
  );
  let build;
  let checkedAt = 0;
  const currentBuild = () => {
    if (
      !build ||
      (options.diagnosticsEnabled && Date.now() - checkedAt > 10_000)
    ) {
      checkedAt = Date.now();
      build = hostBuildId().catch(() => {
        build = null;
        return null;
      });
    }
    return build;
  };

  const find = async () => {
    const found = await hostRuntime.findRunningHost(database);
    if (!found) return null;
    if (found.unreachable) {
      throw new Error(
        "The database is in use by a host that cannot be managed here.",
      );
    }
    const verified = await hostRuntime.verifyPinnedLocalHost({
      managementOnly: true,
      runDirectory: found.runDirectory,
      expectedRecordKey: JSON.stringify(found.record),
      stateDatabasePath: database,
    });
    return {
      ...found,
      info: verified.info,
      problem: verified.problem,
      record: verified.record,
    };
  };

  async function status({ tail = false } = {}) {
    const automatic = hostRuntime.startsWithDream(database);
    let found;
    let problem;
    try {
      found = await find();
    } catch (error) {
      problem = error.message;
    }
    const logPath = found
      ? path.join(found.runDirectory, "host.log")
      : bundledLog;
    const details = tail
      ? {
          logPath,
          database,
          dataDirectory: options.dataDirectory,
          log: await logTail(logPath).catch((error) =>
            error.code === "ENOENT" ? "" : error.message,
          ),
        }
      : {};
    if (!found)
      return {
        automatic,
        running: false,
        ...details,
        ...(problem && { problem }),
      };
    const { record, owner, info } = found;
    const protocol = info.hostProtocolVersion ?? record.hostProtocolVersion;
    const version = info.version ?? record.version;
    const buildId = info.buildId ?? record.buildId;
    let stale = null;
    if (owner === "desktop") {
      if (protocol !== HOST_PROTOCOL_VERSION) stale = "protocol";
      else if (version !== HOST_VERSION) stale = "version";
      else {
        const expected = await currentBuild();
        if (expected && buildId && expected !== buildId) stale = "code";
        else if (expected && !("buildId" in record)) stale = "unknown";
      }
    }
    return {
      ...details,
      automatic,
      external: owner !== "desktop",
      pid: record.pid,
      port: record.port,
      protocol,
      startedAt: record.startedAt,
      idleTimeout: record.idleTimeout,
      remote: info.remote,
      remoteOrigin: info.remoteOrigin,
      remotePort: record.remotePort,
      workload: info.workload,
      problem: found.problem,
      running: true,
      stale,
      version,
      bundledVersion: HOST_VERSION,
    };
  }

  async function perform(action, payload) {
    if (action === "automatic") {
      if (typeof payload !== "boolean")
        throw new Error("Invalid startup setting.");
      hostRuntime.setStartsWithDream(database, payload);
      return;
    }
    if (action === "logs") {
      const found = await find().catch(() => null);
      return showLog(
        found ? path.join(found.runDirectory, "host.log") : bundledLog,
      );
    }
    const found = await find();
    if (action === "start") {
      if (!found) await hostRuntime.startLocalHost(options);
      return;
    }
    if (!found) throw new Error("The local host has stopped.");
    const { record, runDirectory, owner } = found;
    if (action === "stop" || action === "restart") {
      if (owner !== "desktop")
        throw new Error("Manage this host where you started it.");
      if (payload !== undefined && payload !== record.pid)
        throw new Error("The host changed. Try again.");
      if (!(await confirmStop(action))) return;
      const current = await find();
      if (current?.owner !== "desktop" || current.record.token !== record.token)
        throw new Error("The host changed. Try again.");
      const result = await hostRuntime.stopRunningDaemon(runDirectory, {
        expectedToken: record.token,
      });
      if (result.running) throw new Error("The host did not stop.");
      if (action === "restart") {
        if (!result.stopped && (await find()))
          throw new Error("The host changed. Try again.");
        await hostRuntime.startLocalHost(options);
      }
      return;
    }

    throw new Error("That action is unavailable.");
  }
  // One change at a time, whichever window asked.
  let busy = false;
  return {
    async perform(action, payload) {
      if (busy) throw new Error("Another action is in progress.");
      busy = true;
      try {
        await perform(action, payload);
      } finally {
        busy = false;
      }
    },
    status,
  };
}
