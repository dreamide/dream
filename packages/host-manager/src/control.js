// Only the main process reads daemon records or knows the launch credential.
import path from "node:path";
import {
  findRunningHost,
  setStartsWithDream,
  startLocalHost,
  startsWithDream,
  stopRunningDaemon,
  verifyPinnedLocalHost,
} from "@dream/host";

const DEFAULT_RUNTIME = {
  findRunningHost,
  setStartsWithDream,
  startLocalHost,
  startsWithDream,
  stopRunningDaemon,
  verifyPinnedLocalHost,
};

export function localHostControl(
  options,
  { confirmStop, showLog },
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
      managementOnly: true,
      runDirectory: found.runDirectory,
      expectedRecordKey: JSON.stringify(found.record),
      stateDatabasePath: database,
    });
    return { ...found, problem: verified.problem, record: verified.record };
  };

  async function status() {
    const found = await find();
    const automatic = hostRuntime.startsWithDream(database);
    if (!found) return { automatic, running: false };
    const { record, owner } = found;
    return {
      automatic,
      external: owner !== "desktop",
      pid: record.pid,
      problem: found.problem,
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
      if (current?.owner !== "desktop" || current.record.token !== record.token)
        throw new Error("The host changed. Try again.");
      const result = await hostRuntime.stopRunningDaemon(runDirectory, {
        expectedToken: record.token,
      });
      if (result.running) throw new Error("The host did not stop.");
      if (action === "restart" && result.stopped)
        await hostRuntime.startLocalHost(options);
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
