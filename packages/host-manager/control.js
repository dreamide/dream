// Only the main process reads daemon records or knows the launch credential.
import { existsSync } from "node:fs";
import path from "node:path";
import {
  callLocalHostRoute,
  disableLocalHostRelay,
  enableLocalHostRelay,
  hostIdentityFileFor,
  loadHostIdentity,
  registerHostWithRelay,
  stopRunningDaemon,
} from "@dream/host";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { matchesPinnedIdentity } from "@dream/protocol/host-verification.js";
import { requireRelayUrl } from "@dream/protocol/relay-url.js";
import { readRemoteAccess } from "@dream/protocol/remote-access-view.js";
import {
  findRunningHost,
  setStartsWithDream,
  startLocalHost,
  startsWithDream,
} from "./local.js";

export function localHostControl(options, { confirmStop, showLog, openWeb }) {
  const database = options.stateDatabasePath;
  const identityFile = hostIdentityFileFor(database);
  const find = async () => {
    const found = await findRunningHost(database);
    if (!found) return null;
    if (found.unreachable) {
      throw new Error(
        "The database is in use by a host that cannot be managed here.",
      );
    }
    if (
      !existsSync(identityFile) ||
      !matchesPinnedIdentity(loadHostIdentity(identityFile), found.record)
    ) {
      throw new Error(
        "The running host does not match this computer’s saved identity.",
      );
    }
    return found;
  };

  const readAccess = (record) =>
    callLocalHostRoute({
      port: record.port,
      token: record.token,
      route: HOST_ROUTES.remoteAccess,
      timeoutMs: 5000,
    });

  async function status() {
    const found = await find();
    const automatic = startsWithDream(database);
    if (!found) return { automatic, running: false };
    const { record, owner } = found;
    const access = await readAccess(record);
    const view = readRemoteAccess(access);
    return {
      automatic,
      running: true,
      external: owner !== "desktop",
      pid: record.pid,
      version: record.version,
      name: access.machineName,
      relayUrl: access.relayUrl,
      address: view.address,
      enabled: access.enabled,
      configured: view.configured,
      phase: view.phase,
      locked: view.lockedBy?.join(", "),
      problem: access.problem?.message,
    };
  }

  async function perform(action, payload) {
    if (action === "automatic") {
      if (typeof payload !== "boolean")
        throw new Error("Invalid startup setting.");
      setStartsWithDream(database, payload);
      return;
    }
    const found = await find();
    if (action === "start") {
      if (!found) await startLocalHost(options);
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
      const result = await stopRunningDaemon(runDirectory);
      if (result.running) throw new Error("The host did not stop.");
      if (action === "restart" && result.stopped) await startLocalHost(options);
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
      result = await disableLocalHostRelay({
        ...endpoint,
        clearCredentials: action === "forget",
      });
    } else if (action === "enable" && view.configured) {
      result = await callLocalHostRoute({
        ...endpoint,
        route: HOST_ROUTES.remoteAccessEnable,
        body: { mode: "relay" },
        timeoutMs: 180000,
      });
    } else if (action === "register" && !access.enabled) {
      const relayUrl = requireRelayUrl(payload.relayUrl, {
        allowImplicitHttps: true,
      });
      const apiKey = payload.apiKey.trim();
      if (!apiKey) throw new Error("Enter the relay API key.");
      result = await enableLocalHostRelay({
        ...endpoint,
        name: payload.name.trim().slice(0, 80),
        register: async (hostInfo) => ({
          relayUrl,
          machineToken: await registerHostWithRelay({
            relayUrl,
            apiKey,
            hostInfo: { ...hostInfo, hostId: hostInfo.machineId },
            machineName: hostInfo.name,
          }),
        }),
      });
    } else {
      throw new Error("That action is unavailable. Refresh the host status.");
    }
    if (result.problem?.refused) throw new Error(result.problem.message);
  }
  return { status, perform };
}
