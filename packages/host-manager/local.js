// The IDE and manager discover the same daemon by the database it owns.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  ensureDaemon,
  getHostHome,
  getRunDirectory,
  hostOptionFlags,
  probeDaemon,
} from "@dream/host";
import { isStateLockHeld, readStateLockRecord } from "@dream/host/storage";
import {
  HOST_PROTOCOL_VERSION,
  SUPPORTED_HOST_PROTOCOLS,
} from "@dream/protocol/host-protocol.js";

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

// Opting out is per database and independent of any relay registration.
const manualStartFile = (database) => `${database}.manual-start`;
export const startsWithDream = (database) =>
  !existsSync(manualStartFile(database));
export function setStartsWithDream(database, enabled) {
  if (enabled) rmSync(manualStartFile(database), { force: true });
  else writeFileSync(manualStartFile(database), "", { flag: "a", mode: 0o600 });
}
export async function startLocalHost({
  stateDatabasePath,
  clientDirectory,
  dataDirectory,
  diagnosticsEnabled,
  env = process.env,
  ensure = ensureDaemon,
}) {
  const home = childHostHome(stateDatabasePath);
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
  return { ...started, runDirectory };
}
