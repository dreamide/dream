// Only the main process reads daemon records or knows the launch credential.
import path from "node:path";
import {
  disableLocalHostRelay,
  enableLocalHostRelay,
  findRunningHost,
  readLocalHostRemoteAccess,
  setStartsWithDream,
  startLocalHost,
  startsWithDream,
  stopRunningDaemon,
  verifyPinnedLocalHost,
} from "@dream/host";
import { requireRelayUrl } from "@dream/protocol/relay-url.js";
import { readRemoteAccess } from "@dream/protocol/remote-access-view.js";

const DEFAULT_RUNTIME = {
  disableLocalHostRelay,
  enableLocalHostRelay,
  findRunningHost,
  readLocalHostRemoteAccess,
  setStartsWithDream,
  startLocalHost,
  startsWithDream,
  stopRunningDaemon,
  verifyPinnedLocalHost,
};

export function localHostControl(
  options,
  { confirmStop, showLog, openWeb },
  runtime = DEFAULT_RUNTIME,
) {
  const hostRuntime = { ...DEFAULT_RUNTIME, ...runtime };
  const database = options.stateDatabasePath;

  const find = async () => {
    const found = await hostRuntime.findRunningHost(database);
    if (!found) return null;
    if (found.unreachable) {
      throw new Error(
        "The database is in use by a host that cannot be managed here.",
      );
    }
    const verified = await hostRuntime.verifyPinnedLocalHost({
      runDirectory: found.runDirectory,
      stateDatabasePath: database,
    });
    return { ...found, info: verified.info, record: verified.record };
  };

  const readAccess = (record) =>
    hostRuntime.readLocalHostRemoteAccess({
      port: record.port,
      token: record.token,
      timeoutMs: 5000,
    });

  async function status() {
    const found = await find();
    const automatic = hostRuntime.startsWithDream(database);
    if (!found) return { automatic, running: false };
    const { record, owner } = found;
    const access = await readAccess(record);
    const view = readRemoteAccess(access);
    return {
      address: view.address,
      automatic,
      configured: view.configured,
      enabled: access.enabled,
      external: owner !== "desktop",
      locked: view.lockedBy?.join(", "),
      name: access.machineName,
      phase: view.phase,
      pid: record.pid,
      problem: access.problem?.message,
      relayUrl: access.relayUrl,
      running: true,
      version: record.version,
    };
  }

  async function perform(action, payload) {
    if (action === "automatic") {
      if (typeof payload !== "boolean")
        throw new Error("Invalid startup setting.");
      hostRuntime.setStartsWithDream(database, payload);
      return;
    }
    const found = await find();
    if (action === "start") {
      if (!found) await hostRuntime.startLocalHost(options);
      return;
    }
    if (!found) throw new Error("The local host has stopped.");
    const { record, runDirectory, owner } = found;
    if (action === "logs") return showLog(path.join(runDirectory, "host.log"));
    if (action === "stop" || action === "restart") {
      if (owner !== "desktop")
        throw new Error("Manage this host where you started it.");
      if (!(await confirmStop(action))) return;
      const current = await find();
      if (current?.record.token !== record.token)
        throw new Error("The host changed. Try again.");
      const result = await hostRuntime.stopRunningDaemon(runDirectory);
      if (result.running) throw new Error("The host did not stop.");
      if (action === "restart" && result.stopped)
        await hostRuntime.startLocalHost(options);
      return;
    }

    const access = await readAccess(record);
    const view = readRemoteAccess(access);
    if (action === "web" && view.phase === "ready" && view.address) {
      const url = new URL(view.address);
      if (["http:", "https:"].includes(url.protocol)) return openWeb(url.href);
    }
    if (view.lockedBy)
      throw new Error(
        "Remote access is controlled by the host’s startup options.",
      );
    const endpoint = { port: record.port, token: record.token };
    let result;
    if (action === "disable" || action === "forget") {
      result = await hostRuntime.disableLocalHostRelay({
        ...endpoint,
        clearCredentials: action === "forget",
      });
    } else if (action === "enable" && view.configured) {
      result = await hostRuntime.enableLocalHostRelay(endpoint);
    } else if (action === "register" && !access.enabled) {
      const relayUrl = requireRelayUrl(payload.relayUrl, {
        allowImplicitHttps: true,
      });
      const apiKey = payload.apiKey.trim();
      if (!apiKey) throw new Error("Enter the relay API key.");
      result = await hostRuntime.enableLocalHostRelay({
        ...endpoint,
        apiKey,
        name: payload.name.trim().slice(0, 80),
        relayUrl,
      });
    } else {
      throw new Error("That action is unavailable. Refresh the host status.");
    }
    if (result.problem?.refused) throw new Error(result.problem.message);
  }
  return { perform, status };
}
