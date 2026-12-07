#!/usr/bin/env node
// @ts-check
import os from "node:os";
import path from "node:path";
import { startRelayServer } from "./server.js";

const port = Number(process.env.DREAM_RELAY_PORT || 4100);
const host = process.env.DREAM_RELAY_HOST || "127.0.0.1";
const dbPath =
  process.env.DREAM_RELAY_DB ||
  path.join(os.homedir(), ".dream", "relay", "relay.db");
const clientDir =
  process.env.DREAM_RELAY_CLIENT_DIR ||
  path.resolve(import.meta.dirname, "../../../dist");
const publicOrigin = process.env.DREAM_RELAY_ORIGIN || null;

const relay = await startRelayServer({
  port,
  host,
  dbPath,
  clientDir,
  publicOrigin,
});

console.log(`Dream Relay listening at ${relay.origin}`);

const shutdown = async () => {
  await relay.close();
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
