#!/usr/bin/env node
// @ts-check
import os from "node:os";
import path from "node:path";
import { runServiceCommand } from "@dream/linux-service";

// Service management works even when the relay credentials have been removed.
const [command, ...args] = process.argv.slice(2);
if (command === "service") {
  process.exit(runServiceCommand("dream-relay", import.meta.filename, args));
}
if (command !== undefined) {
  const help = ["--help", "-h", "help"].includes(command);
  const output = help ? process.stdout : process.stderr;
  output.write(`Usage: dream-relay [command]

  (no command)  Start Dream Relay
  service       Linux system service: install [--dry-run], uninstall
`);
  process.exit(help ? 0 : 2);
}

const { config: loadDotenv } = await import("dotenv");
const { MIN_RELAY_KEY_LENGTH, startRelayServer, validateRelayKey } =
  await import("./server.js");

const envCandidates = [
  path.resolve(process.cwd(), ".env"),
  path.resolve(import.meta.dirname, "../../../.env"),
];
for (const envPath of new Set(envCandidates)) {
  loadDotenv({ path: envPath, quiet: true });
}

const rawKey = process.env.DREAM_RELAY_KEY;
let relayKey;
try {
  relayKey = validateRelayKey(rawKey);
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "DREAM_RELAY_KEY is invalid.",
  );
  console.error(
    `Set DREAM_RELAY_KEY to a secret string of at least ${MIN_RELAY_KEY_LENGTH} characters, for example:`,
  );
  console.error(
    `  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`,
  );
  process.exit(1);
}

const port = Number(process.env.DREAM_RELAY_PORT || 4100);
const host = process.env.DREAM_RELAY_HOST || "127.0.0.1";
const dbPath =
  process.env.DREAM_RELAY_DB ||
  path.join(os.homedir(), ".dream", "relay", "relay.db");
const clientDir =
  process.env.DREAM_RELAY_CLIENT_DIR ||
  path.resolve(import.meta.dirname, "../../../dist");
const publicOrigin = process.env.DREAM_RELAY_ORIGIN || null;
const trustProxy =
  process.env.DREAM_RELAY_TRUST_PROXY === "1" ||
  process.env.DREAM_RELAY_TRUST_PROXY === "true";
const allowLegacyMerge =
  process.env.DREAM_RELAY_ALLOW_LEGACY_MERGE === "1" ||
  process.env.DREAM_RELAY_ALLOW_LEGACY_MERGE === "true";

const relay = await startRelayServer({
  relayKey,
  port,
  host,
  dbPath,
  clientDir,
  publicOrigin,
  trustProxy,
  allowLegacyMerge,
});

console.log(`Dream Relay listening at ${relay.origin}`);

const shutdown = async () => {
  await relay.close();
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
