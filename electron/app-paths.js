// Shared desktop app paths used by both the IDE (electron/main.js) and
// Dream Host Manager (electron/entry.js).
import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
} from "node:fs";
import path from "node:path";
import { isStateLockHeld } from "@dream/host/storage";

export const APP_USER_DATA_DIR_NAME = "dream";
const LEGACY_DIR_NAME = "dreamide";
const MIGRATION_MARKER = ".migrated-from-dreamide";

// Electron can create a profile under the product name (Dream) before the
// desktop sets userData. On case-insensitive disks that occupies "dream".
const chromiumFiles = new Set([
  "Cache",
  "Code Cache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUCache",
  "GPUPersistentCache",
  "GrShaderCache",
  "Local State",
  "Preferences",
  "ShaderCache",
]);

function desktopDataDirectory(appData) {
  const target = path.join(appData, APP_USER_DATA_DIR_NAME);
  const legacy = path.join(appData, LEGACY_DIR_NAME);
  if (!lstatSync(legacy, { throwIfNoEntry: false })?.isDirectory())
    return target;

  try {
    const existing = lstatSync(target, { throwIfNoEntry: false });
    if (
      existing &&
      (!existing.isDirectory() ||
        readdirSync(target).some((name) => !chromiumFiles.has(name)))
    ) {
      // Never merge two profiles or replace an existing database.
      return target;
    }

    // One directory can hold the installed and development databases, their
    // workspaces and detached hosts. Retry on a later launch if any are busy.
    for (const name of readdirSync(legacy)) {
      const match = /^(.+)\.host-(?:owner|lock)$/.exec(name);
      if (match && isStateLockHeld(path.join(legacy, match[1]))) return legacy;
    }
    // Older Git worktrees have absolute paths recorded in their repositories.
    const worktrees = path.join(legacy, "worktrees");
    if (existsSync(worktrees) && readdirSync(worktrees).length) return legacy;

    // Keep the original Local State with its encrypted credentials. Save any
    // Chromium-only profile intact before renaming the entire data directory.
    const marker = path.join(legacy, MIGRATION_MARKER);
    if (!existsSync(marker)) mkdirSync(marker);
    if (existing) {
      renameSync(target, path.join(legacy, `chromium-backup-${randomUUID()}`));
    }
    renameSync(legacy, target);
    return target;
  } catch (error) {
    // Windows may still have files open. Never start a blank profile on failure.
    if (!existsSync(legacy) && existsSync(target)) return target;
    console.warn(
      "Could not move Dream's data folder. Retrying next launch.",
      error,
    );
    return legacy;
  }
}

// Keep absolute database overrides inside the profile that actually opened,
// including when a running host delayed the rename. Paths elsewhere stay put.
export function desktopDatabasePath(dataDirectory, database) {
  if (!database || !path.isAbsolute(database)) return database;
  const pending = path.basename(dataDirectory) === LEGACY_DIR_NAME;
  const otherDirectory = path.join(
    path.dirname(dataDirectory),
    pending ? APP_USER_DATA_DIR_NAME : LEGACY_DIR_NAME,
  );
  if (path.relative(otherDirectory, path.dirname(database)) !== "")
    return database;
  if (
    !pending &&
    (!existsSync(path.join(dataDirectory, MIGRATION_MARKER)) ||
      existsSync(database))
  )
    return database;
  return path.join(dataDirectory, path.basename(database));
}

/**
 * @param {{
 *   app: { isPackaged: boolean, getPath: (name: "appData") => string },
 *   rootDir: string,
 *   platform?: NodeJS.Platform,
 *   resourcesPath?: string,
 * }} options
 */
export function resolveDesktopAppPaths({
  app,
  rootDir,
  platform = process.platform,
  resourcesPath = process.resourcesPath,
}) {
  const iconFileName = platform === "win32" ? "icon.ico" : "icon.png";
  const appData = app.getPath("appData");
  const dataDirectory = desktopDataDirectory(appData);
  const database = process.env.DREAM_DB_PATH?.trim();
  if (database)
    process.env.DREAM_DB_PATH = desktopDatabasePath(dataDirectory, database);
  return {
    dataDirectory,
    icon: app.isPackaged
      ? path.join(resourcesPath, iconFileName)
      : path.join(rootDir, "public", iconFileName),
  };
}
