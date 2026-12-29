// The desktop's own workspace database, apart from its local host's.
//
// A host's state database (dream.db) holds its catalog: projects, chats,
// transcripts, run queues, provider and device sessions. The desktop's
// workspace (its config and settings, saved prompts, which projects are
// open where and their layout) is this client's, not the host's, and lives
// beside it in `<name>.workspace.db`. Each file has exactly one writer: the
// host's save queue for the catalog, the desktop's for its workspace, so a
// host can run in a process of its own (`dream-host`) without two processes
// writing one file.
//
// Both use the one schema and its migrations; each uses only its own
// tables: the workspace's `config`, `saved_prompts` and `workspace_projects`,
// the host's everything else.
//
// Moving an existing workspace out of the state database happens once, at
// startup, before either writer opens a file, and never changes the state
// database:
//   1. a consistent copy of the state database (VACUUM INTO) is kept under
//      `backups/`, and brought to the current schema;
//   2. the workspace tables are copied from that copy into
//      `<name>.workspace.db.partial`;
//   3. the partial file is renamed into place.
// An interruption before the rename leaves only a partial file, which the
// next start discards and does again; after it, the move is done. The
// workspace tables left in the state database are no longer read or written.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tableExists } from "@dream/host/storage";
import { workspaceKey } from "./desktop-profile.js";
import {
  closeWorkspaceDatabase,
  openWorkspaceDatabase,
  writeConfigValue,
} from "./workspace-state.js";

/** The tables that are the client's workspace, not the host's catalog. */
export const WORKSPACE_TABLES = Object.freeze([
  "config",
  "saved_prompts",
  "workspace_projects",
]);

const MIGRATED_FROM_KEY = "workspaceDatabase.migratedFrom";

/** The workspace database beside the state database `stateDatabasePath`. */
export const resolveWorkspaceDatabasePath = (stateDatabasePath) => {
  const parsed = path.parse(stateDatabasePath);
  const base = parsed.ext === ".db" ? parsed.name : parsed.base;
  return path.join(parsed.dir, `${base}.workspace.db`);
};

const sidecars = (file) => [
  file,
  `${file}-wal`,
  `${file}-shm`,
  `${file}-journal`,
];

const removeWithSidecars = (file) => {
  for (const candidate of sidecars(file)) rmSync(candidate, { force: true });
};

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;

/**
 * Makes sure the workspace database exists, moving the workspace out of the
 * state database the first time. Synchronous: it runs once, at startup,
 * before the save queues start.
 * @param {{ stateDatabasePath: string, now?: () => Date }} options
 * @returns {{ workspaceDatabasePath: string, migrated: boolean, backupPath: string | null }}
 */
export function prepareWorkspaceDatabase({
  stateDatabasePath,
  now = () => new Date(),
}) {
  const workspaceDatabasePath = resolveWorkspaceDatabasePath(stateDatabasePath);
  const partialPath = `${workspaceDatabasePath}.partial`;

  // Done before (the rename is the last step).
  if (existsSync(workspaceDatabasePath)) {
    removeWithSidecars(partialPath);
    return { backupPath: null, migrated: false, workspaceDatabasePath };
  }
  // A move that did not finish: start it over.
  removeWithSidecars(partialPath);
  // Nothing to move: a new install starts with an empty workspace.
  if (!existsSync(stateDatabasePath)) {
    return { backupPath: null, migrated: false, workspaceDatabasePath };
  }

  const at = now();
  const stamp = at.toISOString().replace(/[:.]/g, "-");
  const backupDirectory = path.join(path.dirname(stateDatabasePath), "backups");
  mkdirSync(backupDirectory, { recursive: true });
  const backupPath = path.join(
    backupDirectory,
    `${path.parse(stateDatabasePath).name}-before-workspace-split-${stamp}.db`,
  );

  // 1. A consistent copy, the WAL included, without writing the original.
  removeWithSidecars(backupPath);
  const source = new DatabaseSync(stateDatabasePath, { readOnly: true });
  try {
    source.exec(`VACUUM INTO ${quote(backupPath)}`);
  } finally {
    source.close();
  }
  // Brought to the current schema, so its tables match the workspace's.
  // (Migrating the copy leaves the original as it was.)
  // One self-contained file: no WAL sidecar to lose when it is copied, and
  // none a read-only reader would need.
  openWorkspaceDatabase(backupPath).exec("PRAGMA journal_mode = DELETE");
  closeWorkspaceDatabase();

  // 2. The workspace tables, from the copy into a partial file.
  const workspace = openWorkspaceDatabase(partialPath);
  try {
    workspace.exec(`ATTACH DATABASE ${quote(backupPath)} AS source`);
    workspace.exec("BEGIN");
    try {
      for (const table of WORKSPACE_TABLES) {
        workspace.exec(`DELETE FROM main.${table}`);
        workspace.exec(
          `INSERT INTO main.${table} SELECT * FROM source.${table}`,
        );
      }
      workspace
        .prepare(
          "INSERT INTO config (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        )
        .run(
          MIGRATED_FROM_KEY,
          JSON.stringify({
            at: at.toISOString(),
            backup: backupPath,
            from: path.basename(stateDatabasePath),
          }),
          at.toISOString(),
        );
      workspace.exec("COMMIT");
    } catch (error) {
      workspace.exec("ROLLBACK");
      throw error;
    }
    workspace.exec("DETACH DATABASE source");
    // One file to rename: everything checkpointed into it.
    workspace.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    workspace.exec("PRAGMA journal_mode = DELETE");
  } finally {
    closeWorkspaceDatabase();
  }

  // 3. In place: from here on, the move is done.
  renameSync(partialPath, workspaceDatabasePath);
  return { backupPath, migrated: true, workspaceDatabasePath };
}

// Called under the selected workspace's lifetime lock, before starting its writer.
// Keep the original rows until the replacement is complete and self-contained.
const OWNER = "desktop.workspaceOwner";
const BACKUP = "desktop.mixedBackup";

const configValue = (db, key) =>
  !tableExists(db, "config")
    ? null
    : JSON.parse(
        db.prepare("SELECT value FROM config WHERE key=?").get(key)?.value ??
          "null",
      );

function recoverLayout(db, localPath, identity) {
  if (!existsSync(localPath)) return;
  const local = new DatabaseSync(localPath, { readOnly: true });
  let backup;
  try {
    backup = configValue(local, BACKUP);
  } finally {
    local.close();
  }
  if (typeof backup !== "string" || !existsSync(backup)) return;
  const original = new DatabaseSync(backup, { readOnly: true });
  try {
    const connections = configValue(original, "hostConnections");
    if (!Array.isArray(connections)) return;
    const matches = connections.filter((c) => c?.hostId === identity.hostId);
    const match = matches[0];
    if (
      matches.length !== 1 ||
      typeof match.id !== "string" ||
      !match.id.trim() ||
      match.id.trim() !== match.id ||
      connections.filter((c) => c?.fingerprint === identity.fingerprint)
        .length !== 1 ||
      match.id === "local" ||
      match.version !== 1 ||
      !match.verifiedAt ||
      match.fingerprint !== identity.fingerprint ||
      connections.filter((c) => c?.id === match.id).length !== 1
    )
      return;
    // Import only layout. A stale snapshot must never supply a project or path.
    const rows = original
      .prepare(
        "SELECT project_id,status,sort_order,ui,last_used_at,updated_at FROM workspace_projects WHERE host_id=?",
      )
      .all(match.id);
    const insert = db.prepare(
      "INSERT INTO workspace_projects(host_id,project_id,status,sort_order,ui,last_used_at,snapshot,updated_at) VALUES ('local',?,?,?,?,?,'{}',?)",
    );
    for (const row of rows)
      insert.run(
        row.project_id,
        row.status,
        row.sort_order,
        row.ui,
        row.last_used_at,
        row.updated_at,
      );
    const active = configValue(original, "activeProjectId");
    if (rows.some((row) => row.project_id === active && row.status === "open"))
      writeConfigValue(db, { key: "activeProjectId", value: active });
  } finally {
    original.close();
  }
}

export function isolateWorkspace({ profile, identity = null, beforeReplace }) {
  const target = profile.workspacePath(identity);
  const owner = identity ? workspaceKey(identity) : "local";
  const partial = `${target}.converting`;
  removeWithSidecars(partial);
  let backup = null;
  let mixed = false;
  if (existsSync(target)) {
    const source = new DatabaseSync(target);
    try {
      const previous = configValue(source, OWNER);
      if (previous === owner) return null;
      if (previous !== null || identity)
        throw new Error("This workspace belongs to another Host.");
      const directory = path.join(path.dirname(target), "backups");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      backup = path.join(
        directory,
        `${path.basename(target)}-mixed-${randomUUID()}.db`,
      );
      source.exec(`VACUUM INTO ${quote(backup)}`);
    } finally {
      source.close();
    }
    const fd = openSync(backup, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    copyFileSync(backup, partial);
  }
  const db = openWorkspaceDatabase(partial);
  try {
    db.exec("PRAGMA journal_mode=DELETE; BEGIN");
    if (identity) recoverLayout(db, profile.localPath, identity);
    else if (backup) {
      const local = db
        .prepare(
          "SELECT project_id,status FROM workspace_projects WHERE host_id='local' ORDER BY sort_order",
        )
        .all();
      const foreign = new Set(
        db
          .prepare(
            "SELECT project_id FROM workspace_projects WHERE host_id<>'local'",
          )
          .all()
          .map((row) => row.project_id),
      );
      mixed =
        foreign.size > 0 ||
        configValue(db, "hostConnections")?.some?.((c) => c?.id !== "local") ||
        Boolean(configValue(db, "settings.sshHosts")?.length);
      const ids = new Set(local.map((row) => row.project_id));
      for (const key of [
        "activeBrowserTabIdByProject",
        "browserTabsByProject",
      ]) {
        const raw = configValue(db, key);
        if (raw && typeof raw === "object" && !Array.isArray(raw))
          writeConfigValue(db, {
            key,
            value: Object.fromEntries(
              Object.entries(raw).filter(
                ([id]) => ids.has(id) && !foreign.has(id),
              ),
            ),
          });
      }
      const open = local.filter((row) => row.status === "open");
      const active = configValue(db, "activeProjectId");
      if (foreign.has(active) || !open.some((row) => row.project_id === active))
        writeConfigValue(db, {
          key: "activeProjectId",
          value: open[0]?.project_id ?? null,
        });
      db.exec(
        "DELETE FROM workspace_projects WHERE host_id<>'local'; DELETE FROM config WHERE key IN ('hostConnections','settings.sshHosts','activeHostId','lastActiveProjectIdByHost')",
      );
      if (mixed) writeConfigValue(db, { key: BACKUP, value: backup });
    }
    writeConfigValue(db, { key: OWNER, value: owner });
    db.exec("COMMIT");
  } finally {
    closeWorkspaceDatabase();
  }
  const partialFd = openSync(partial, "r+");
  try {
    fsyncSync(partialFd);
  } finally {
    closeSync(partialFd);
  }
  beforeReplace?.();
  if (backup) {
    const source = new DatabaseSync(target);
    try {
      const checkpoint = source
        .prepare("PRAGMA wal_checkpoint(TRUNCATE)")
        .get();
      if (
        checkpoint.busy ||
        source.prepare("PRAGMA journal_mode=DELETE").get().journal_mode !==
          "delete"
      )
        throw new Error("Close other readers before upgrading the workspace.");
    } finally {
      source.close();
    }
  } else if (sidecars(target).some((file) => existsSync(file)))
    throw new Error("Restore the complete workspace before continuing.");

  renameSync(partial, target);
  return mixed ? backup : null;
}
