// Local-host runtime lifecycle and identity-pinned verification shared by
// the desktop attachment (electron/desktop-host.js) and in-app controls
// (packages/host-manager/src/control.js).

import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HOST_PROTOCOL_VERSION } from "@dream/protocol/host-protocol.js";
import {
  hostProtocolProblem,
  matchesPinnedIdentity,
} from "@dream/protocol/host-verification.js";
import { isStateLockHeld, readStateLockRecord } from "../storage/state-lock.js";
import { ensureDaemon, probeDaemon } from "./daemon.js";
import { hostIdentityFileFor, loadHostIdentity } from "./identity.js";
import { hostOptionFlags } from "./options.js";
import { getHostHome, getRunDirectory } from "./run-directory.js";

/** The host home of the desktop's own host, beside its database. */
export const childHostHome = (stateDatabasePath) => `${stateDatabasePath}.host`;

const probeAnyProtocol = (runDirectory) =>
  probeDaemon(runDirectory, { protocolVersion: null });

const fallbackRunDirectories = (home) => {
  // Discover old records even when the protocol is too old for attachment.
  const directories = [];
  for (let protocol = HOST_PROTOCOL_VERSION; protocol >= 1; protocol -= 1) {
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

// Opting out is per database.
const manualStartFile = (database) => `${database}.manual-start`;

export const startsWithDream = (database) =>
  !existsSync(manualStartFile(database));

export function setStartsWithDream(database, enabled) {
  if (enabled) rmSync(manualStartFile(database), { force: true });
  else writeFileSync(manualStartFile(database), "", { flag: "a", mode: 0o600 });
}

export async function startLocalHost({
  stateDatabasePath,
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
      env,
      flags: hostOptionFlags({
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

/**
 * Verifies a running local host at `runDirectory` owns `stateDatabasePath`,
 * speaks a supported protocol, and matches this machine's pinned identity
 * (including public key) in a single `/api/host-info` round-trip.
 * @param {{
 *   stateDatabasePath: string,
 *   runDirectory: string,
 *   expectedRecordKey?: string | null,
 *   expectedIdentity?: { hostId: string, fingerprint: string, publicKey: string } | null,
 *   managementOnly?: boolean,
 *   requireTerminalDiscovery?: boolean,
 *   unavailableMessage?: string,
 *   probe?: typeof probeDaemon,
 * }} options
 */
export async function verifyPinnedLocalHost({
  stateDatabasePath,
  runDirectory,
  expectedRecordKey = null,
  expectedIdentity = null,
  managementOnly = false,
  requireTerminalDiscovery = false,
  unavailableMessage = "The local host is offline.",
  probe = probeDaemon,
}) {
  const probed = await probe(runDirectory, {
    protocolVersion: null,
    withInfo: true,
  });
  if (!probed) throw new Error(unavailableMessage);
  const running = probed.record ?? probed;
  const info = probed.info ?? null;
  if (expectedRecordKey && JSON.stringify(running) !== expectedRecordKey) {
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
  const identityFile = hostIdentityFileFor(stateDatabasePath);
  if (!existsSync(identityFile)) {
    throw new Error(
      "The desktop's host identity is missing. Attach to the host using the original desktop data directory and database.",
    );
  }
  const identity = expectedIdentity ?? loadHostIdentity(identityFile);
  if (!info) throw new Error("The host refused attachment.");

  const problem = hostProtocolProblem(info.hostProtocolVersion);
  if (problem && !managementOnly) throw new Error(problem);
  if (
    requireTerminalDiscovery &&
    !info.capabilities?.includes("terminal-discovery")
  ) {
    throw new Error(
      "Update and restart the host before attaching this desktop; it does not support terminal discovery.",
    );
  }
  // Stricter than a route's pin: the local identity always has a fingerprint,
  // and the process and public key must match as well.
  if (
    info.pid !== running.pid ||
    !matchesPinnedIdentity(identity, info) ||
    info.publicKey !== identity.publicKey
  ) {
    throw new Error(
      "The host is a different host. Restore the original host data and identity before attaching.",
    );
  }
  // Management can inspect and stop a pinned older writer without ever
  // giving the IDE an endpoint on an incompatible protocol.
  if (managementOnly) return { identity, info, record: running, problem };
  return {
    endpoint: {
      baseUrl: `http://127.0.0.1:${running.port}`,
      token: running.token,
    },
    identity,
    info,
    record: running,
  };
}
