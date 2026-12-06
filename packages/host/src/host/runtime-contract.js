// What a Host runtime is: its platform, protocol, capabilities, storage
// format and database migrations, which `dream-host version` prints after
// an install.
import { fileURLToPath } from "node:url";
import {
  HOST_CAPABILITIES,
  HOST_PROTOCOL_VERSION,
} from "@dream/protocol/host-protocol.js";
import { readMigrationFiles } from "drizzle-orm/migrator";

// Bump for incompatible persisted JSON/queue/session semantics, even when no
// SQL migration changes. Such a release needs a coordinated data upgrade.
const HOST_STORAGE_FORMAT_VERSION = 1;

/* global __DREAM_HOST_VERSION__ */
export function runtimeContract() {
  const migrationsFolder = fileURLToPath(
    new URL(
      typeof __DREAM_HOST_VERSION__ === "string" ? "./drizzle/" : "../drizzle/",
      import.meta.url,
    ),
  );
  return {
    arch: process.arch,
    capabilities: HOST_CAPABILITIES,
    hostProtocolVersion: HOST_PROTOCOL_VERSION,
    migrations: readMigrationFiles({ migrationsFolder }).map((migration) => ({
      hash: migration.hash,
      when: migration.folderMillis,
    })),
    platform: process.platform,
    storageFormatVersion: HOST_STORAGE_FORMAT_VERSION,
  };
}
