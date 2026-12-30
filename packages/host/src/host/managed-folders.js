// Managed folders (GLOSSARY.md): Project folders the Host makes and removes
// with the Project. A standalone chat's chat folder (`chat`) and the folder
// of a Project of a client's own kind are owned here behind one lifecycle:
// create, verify, remove, sweep, restore and move.
//
// Every host on a machine shares the roots under `~/.dream`, but each has
// its own state database, so every folder's name ends with its database's
// owner tag: a host removes only real folders directly under their real root
// carrying its own tag, never another database's, a user folder, or a symlink.
//
// A root must not be inside a git checkout: agents would read that
// repository's instructions and git would report its status, so creating a
// folder there is refused.
import { createHash } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeProjectPathKey } from "@dream/protocol/catalog-entries.js";
import {
  BOT_KIND,
  CHAT_KIND,
  IMAGE_KIND,
  isBuiltInKind,
  isProjectKind,
  projectKindOf,
} from "@dream/protocol/project-kinds.js";
import { resolveHostDirectory } from "../api/host-directory-routes.js";
import { runGitCommand } from "../api/project-git/core.js";

/** How many hex characters of the database path's hash tag a folder. */
const OWNER_TAG_LENGTH = 8;

/** How many characters of an id name a Managed folder. */
const ID_PREFIX_LENGTH = 8;

/** A Project id a client-kind folder may be named for: at least 8 chars. */
const PROJECT_ID_PATTERN = /^[A-Za-z0-9-]{8,}$/;

/** The longest slug of a Project's name in its folder's name. */
const SLUG_LENGTH = 32;

/** The most seed files a new folder may be given. */
export const SEED_FILES_MAX = 100;

/** The most a new folder's seed files may hold together, in bytes. */
export const SEED_FILES_MAX_BYTES = 1024 * 1024;

/** A folder this young may not have reached the catalog yet. */
export const MANAGED_FOLDER_SWEEP_GRACE_MS = 60 * 60 * 1000;

/** What a chat folder may hold and still be swept: nothing an agent made. */
const CHAT_DISPOSABLE_ENTRIES = new Set(["node_modules"]);

/**
 * The chat folders being converted right now. Nothing recreates one
 * (restoreChatFolder), removes one, or sweeps one meanwhile.
 * @type {Set<string>}
 */
const convertingFolders = new Set();

/**
 * The tag naming which state database made a Managed folder.
 * @param {string} databasePath
 */
export const getManagedFolderOwner = (databasePath) =>
  createHash("sha256")
    .update(normalizeProjectPathKey(path.resolve(databasePath)))
    .digest("hex")
    .slice(0, OWNER_TAG_LENGTH);

/** This host's owner tag, or null when no host is configured. */
export const defaultManagedFolderOwner = async () => {
  try {
    const { resolveStateDatabasePath } = await import("../persisted-state.js");
    const database = resolveStateDatabasePath();
    const directory = path.dirname(database);
    // Keep ownership of existing chats and bots after the desktop moves its
    // profile. Only a migrated profile uses the original database path's tag.
    if (
      path.basename(directory) === "dream" &&
      (await exists(path.join(directory, ".migrated-from-dreamide")))
    ) {
      return getManagedFolderOwner(
        path.join(path.dirname(directory), "dreamide", path.basename(database)),
      );
    }
    return getManagedFolderOwner(database);
  } catch {
    return null;
  }
};

/** Why a Managed folder cannot be created, changed, moved or removed. */
export class ManagedFolderError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "ManagedFolderError";
    this.code = code;
  }
}

const exists = async (target) => {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
};

/** The closest folder at or above `folder` that exists. */
const nearestExistingFolder = async (folder) => {
  let current = folder;
  while (!(await exists(current))) {
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return current;
};

/**
 * The top level of the git work tree `folder` is inside, or null. A missing
 * git counts as no work tree.
 * @param {string} folder
 */
export const defaultFindGitTopLevel = async (folder) => {
  const result = await runGitCommand(folder, ["rev-parse", "--show-toplevel"], {
    allowFailure: true,
  });
  const topLevel = result.ok ? result.stdout.trim() : "";
  return topLevel || null;
};

/** The same path, compared as the filesystem compares it. */
const samePath = (left, right) =>
  process.platform === "win32" || process.platform === "darwin"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;

/** A path as a key that compares the way the filesystem does. */
const pathKey = (value) => {
  const resolved = path.resolve(value);
  return process.platform === "win32" || process.platform === "darwin"
    ? resolved.toLowerCase()
    : resolved;
};

/** Whether `child` is `parent` or inside it, a whole segment at a time. */
const isWithin = (parent, child) => {
  const relative = path.relative(pathKey(parent), pathKey(child));
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
};

const pad = (value) => String(value).padStart(2, "0");

/** A Project's name as the start of a folder name. */
export const slugOfName = (name, fallback = "project") =>
  String(name ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_LENGTH)
    .replace(/-+$/g, "") || fallback;

// ── Roots & naming per Project kind ──────────────────────────────────

/** The folder that holds every chat folder on this host. */
export const getChatFoldersRoot = (home = os.homedir()) =>
  path.join(home, ".dream", "chats");

/** The default parent for client kinds without a dedicated directory. */
export const getKindFoldersRoot = (home = os.homedir()) =>
  path.join(home, ".dream", "projects");

const dedicatedFolders = new Map([
  [BOT_KIND, "bots"],
  [IMAGE_KIND, "images"],
]);
const defaultKindRoot = (kind, home) =>
  path.join(getKindFoldersRoot(home), kind);

/**
 * The folder that holds the folders of Projects of a client's `kind`.
 * @param {string} kind
 * @param {string} [home]
 */
export const getKindFolderRoot = (kind, home = os.homedir()) => {
  const directory = dedicatedFolders.get(kind);
  return directory
    ? path.join(home, ".dream", directory)
    : defaultKindRoot(kind, home);
};

/**
 * A chat folder's name: the host's local date, the start of the Project id
 * and the owner tag, e.g. `2026-11-16-1a2b3c4d-9f8e7d6c`.
 * @param {string} projectId
 * @param {Date} date
 * @param {string} owner
 */
export const getChatFolderName = (projectId, date, owner) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${projectId.slice(0, ID_PREFIX_LENGTH)}-${owner}`;

/**
 * A client kind's folder name: the slug of the Project's name, the start of
 * its id and the owner tag, e.g. `meeting-notes-1a2b3c4d-9f8e7d6c`.
 * @param {string} projectId
 * @param {string | null | undefined} name
 * @param {string} owner
 */
export const getKindFolderName = (projectId, name, owner) =>
  `${slugOfName(name, "project")}-${projectId.slice(0, ID_PREFIX_LENGTH)}-${owner}`;

/** Whether `kind` gets client-kind folders. */
const isClientFolderKind = (kind) =>
  isProjectKind(kind) && !isBuiltInKind(kind);

/** Whether `name` is a chat folder made by `owner`. */
const isChatFolderName = (name, owner) =>
  typeof name === "string" &&
  /^\d{4}-\d{2}-\d{2}-[A-Za-z0-9-]{1,8}-[0-9a-f]+$/.test(name) &&
  name.endsWith(`-${owner}`);

/** Whether `name` is a client-kind folder made by `owner` (for `projectId` when given). */
const isKindFolderName = (name, { owner, projectId }) =>
  typeof name === "string" &&
  /^[a-z0-9-]+-[A-Za-z0-9-]{1,8}-[0-9a-f]+$/.test(name) &&
  name.endsWith(
    projectId
      ? `-${projectId.slice(0, ID_PREFIX_LENGTH)}-${owner}`
      : `-${owner}`,
  );

// ── Core creation & verification primitives ──────────────────────────

/**
 * Seed files as relative paths and their text, refusing a path that leaves
 * the folder and more than the limits allow.
 * @param {unknown} files
 * @returns {[string, string][]}
 */
const seedEntries = (files) => {
  if (files === undefined || files === null) return [];
  if (typeof files !== "object" || Array.isArray(files)) {
    throw new ManagedFolderError("bad-seed", "Seed files must be an object.");
  }
  const entries = Object.entries(files);
  if (entries.length > SEED_FILES_MAX) {
    throw new ManagedFolderError(
      "bad-seed",
      `A folder may be seeded with at most ${SEED_FILES_MAX} files.`,
    );
  }
  let bytes = 0;
  const seen = new Set();
  return entries.map(([relative, text]) => {
    const normalized = path
      .normalize(relative)
      .replace(/[\\/]+$/, "")
      .replace(/^(\.[\\/])+/, "");
    const key =
      process.platform === "win32" || process.platform === "darwin"
        ? normalized.toLowerCase()
        : normalized;
    if (
      typeof text !== "string" ||
      !relative.trim() ||
      path.isAbsolute(relative) ||
      !normalized ||
      normalized === "." ||
      normalized.split(/[\\/]/).includes("..") ||
      relative.includes("\0") ||
      (process.platform === "win32" && relative.includes(":")) ||
      seen.has(key)
    ) {
      throw new ManagedFolderError(
        "bad-seed",
        `${relative} is not a file inside the folder.`,
      );
    }
    seen.add(key);
    bytes += Buffer.byteLength(text);
    if (bytes > SEED_FILES_MAX_BYTES) {
      throw new ManagedFolderError(
        "bad-seed",
        `Seed files may hold at most ${SEED_FILES_MAX_BYTES} bytes.`,
      );
    }
    return [normalized, text];
  });
};

/**
 * Creates a Managed folder `name` under `root` with its seed: empty
 * `folders` and `files` (relative path to text). Refused when the root is
 * inside a git work tree. The leaf is created non-recursively, so a folder
 * that already exists is never handed out twice, and a failed seed removes
 * the folder again.
 * @param {{
 *   root: string,
 *   name: string,
 *   folders?: string[],
 *   files?: Record<string, string> | null,
 *   findGitTopLevel?: (folder: string) => Promise<string | null>,
 *   unavailable: string,
 * }} options
 * @returns {Promise<{ path: string }>}
 */
export async function createManagedFolder({
  root,
  name,
  folders = [],
  files = null,
  findGitTopLevel = defaultFindGitTopLevel,
  unavailable,
}) {
  const seeds = seedEntries(files);
  const existing = await nearestExistingFolder(root);
  const topLevel = existing ? await findGitTopLevel(existing) : null;
  if (topLevel) {
    throw new ManagedFolderError(
      "inside-git",
      `${unavailable} are unavailable because ${root} is inside the Git repository at ${path.normalize(topLevel)}.`,
    );
  }
  await mkdir(root, { recursive: true });
  const folder = path.join(root, name);
  try {
    await mkdir(folder);
  } catch (error) {
    if (error?.code === "EEXIST") {
      throw new ManagedFolderError("exists", `${folder} already exists.`);
    }
    throw error;
  }
  try {
    for (const child of folders) {
      await mkdir(path.join(folder, child), { recursive: true });
    }
    for (const [relative, text] of seeds) {
      const target = path.join(folder, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, text, { flag: "wx" });
    }
  } catch (error) {
    await rm(folder, { force: true, recursive: true }).catch(() => {});
    if (["EEXIST", "ENOTDIR", "EISDIR"].includes(error?.code)) {
      throw new ManagedFolderError(
        "bad-seed",
        "Two seed files cannot share a path, or be a file and a folder.",
      );
    }
    throw error;
  }
  return { path: folder };
}

/**
 * The real path of `folder` when it is a real folder (not a link or
 * junction) directly inside `root`'s real location and its name passes
 * `isName`; null otherwise. Nothing else is ever removed or swept as a
 * Managed folder.
 * @param {string} folder
 * @param {string} root
 * @param {(name: string) => boolean} isName
 */
export const verifyManagedFolder = async (folder, root, isName) => {
  if (typeof folder !== "string" || !folder.trim()) return null;
  const resolved = path.resolve(folder);
  const name = path.basename(resolved);
  if (!isName(name)) return null;
  if (!samePath(path.dirname(resolved), path.resolve(root))) return null;
  const stats = await lstat(resolved).catch(() => null);
  if (!stats?.isDirectory() || stats.isSymbolicLink()) return null;
  const [realFolder, realRoot] = await Promise.all([
    realpath(resolved).catch(() => null),
    realpath(root).catch(() => null),
  ]);
  return realFolder &&
    realRoot &&
    samePath(path.dirname(realFolder), realRoot) &&
    samePath(path.basename(realFolder), name)
    ? realFolder
    : null;
};

/** The real folder of an image collection owned by this Host. */
export const verifyCollectionFolder = async (folder, projectId) => {
  const owner = await defaultManagedFolderOwner();
  if (!owner || !PROJECT_ID_PATTERN.test(projectId)) return null;
  const root = kindFolderRootForPath(IMAGE_KIND, folder);
  return verifyManagedFolder(folder, root, (name) =>
    isKindFolderName(name, { owner, projectId }),
  );
};

// A move to a dedicated root may have been deferred (e.g. an open file).
const kindFolderRootForPath = (kind, folder, home = os.homedir()) => {
  const original = defaultKindRoot(kind, home);
  return samePath(path.dirname(path.resolve(folder)), path.resolve(original))
    ? original
    : getKindFolderRoot(kind, home);
};

// ── Unified kind-parameterized lifecycle ─────────────────────────────

/**
 * Creates a Managed folder for a Project of `kind` (`chat` or a client kind)
 * and returns its path.
 * @param {{
 *   kind: string,
 *   projectId: string,
 *   name?: string | null,
 *   files?: Record<string, string> | null,
 *   folders?: string[],
 *   home?: string,
 *   now?: Date,
 *   owner?: string | null,
 *   findGitTopLevel?: (folder: string) => Promise<string | null>,
 * }} options
 */
export async function createProjectFolder({
  kind,
  projectId,
  name = null,
  files = null,
  folders = [],
  home = os.homedir(),
  now = new Date(),
  owner,
  findGitTopLevel,
}) {
  const tag = owner ?? (await defaultManagedFolderOwner());
  if (!tag) throw new Error("No host is configured to own a folder.");

  if (kind === CHAT_KIND) {
    return createManagedFolder({
      files,
      findGitTopLevel,
      folders,
      name: getChatFolderName(projectId, now, tag),
      root: getChatFoldersRoot(home),
      unavailable: "Chats",
    });
  }
  if (!isClientFolderKind(kind)) {
    throw new ManagedFolderError("bad-kind", `${kind} has no folders.`);
  }
  if (!PROJECT_ID_PATTERN.test(projectId)) {
    throw new ManagedFolderError("bad-id", "projectId must be a Project id.");
  }
  return createManagedFolder({
    files,
    findGitTopLevel,
    folders,
    name: getKindFolderName(projectId, name, tag),
    root: getKindFolderRoot(kind, home),
    unavailable: "Projects of this kind",
  });
}

/**
 * Removes Managed folders of removed Projects (`chat` or client kinds), files
 * and all. Any path that is not a verified real folder owned
 * by this host (or is still claimed by a Project, or being converted) is
 * left untouched.
 * @param {{ id?: string, kind: string, path: string }[]} entries
 * @param {{ claimed?: () => Promise<string[]>, home?: string, owner?: string | null }} [options]
 * @returns {Promise<string[]>} the folders removed
 */
export async function removeManagedFolders(
  entries,
  { claimed = async () => [], home = os.homedir(), owner } = {},
) {
  const removed = [];
  if (!Array.isArray(entries) || entries.length === 0) return removed;
  const tag = owner ?? (await defaultManagedFolderOwner());
  if (!tag) return removed;
  const claimedKeys = new Set(
    (await claimed()).map((projectPath) =>
      normalizeProjectPathKey(
        typeof projectPath === "string" ? projectPath : "",
      ),
    ),
  );

  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.path !== "string" ||
      !entry.path.trim() ||
      typeof entry.kind !== "string"
    ) {
      continue;
    }
    const folder = path.resolve(entry.path);
    if (claimedKeys.has(normalizeProjectPathKey(folder))) continue;
    if (entry.kind === CHAT_KIND && convertingFolders.has(pathKey(folder))) {
      continue;
    }

    let root;
    /** @type {(name: string) => boolean} */
    let isName;
    if (entry.kind === CHAT_KIND) {
      root = getChatFoldersRoot(home);
      isName = (name) => isChatFolderName(name, tag);
    } else if (
      isClientFolderKind(entry.kind) &&
      typeof entry.id === "string" &&
      PROJECT_ID_PATTERN.test(entry.id)
    ) {
      root = kindFolderRootForPath(entry.kind, folder, home);
      isName = (name) =>
        isKindFolderName(name, { owner: tag, projectId: entry.id });
    } else {
      continue;
    }

    try {
      const verified = await verifyManagedFolder(folder, root, isName);
      if (!verified) continue;
      await rm(verified, { force: true, recursive: true });
      removed.push(folder);
    } catch (error) {
      console.warn(`Unable to remove the folder ${folder}.`, error);
    }
  }
  return removed;
}

const listDirEntries = (folder) =>
  readdir(folder, { withFileTypes: true }).catch((error) => {
    if (error?.code === "ENOENT") return [];
    throw error;
  });

const readOwnedProjectKeys = async (catalog) => {
  const projectPaths = catalog.listProjectPaths
    ? await catalog.listProjectPaths()
    : (await catalog.list()).projects.map((project) =>
        typeof project?.path === "string" ? project.path : "",
      );
  return new Set(
    projectPaths.map((projectPath) =>
      normalizeProjectPathKey(
        typeof projectPath === "string" ? projectPath : "",
      ),
    ),
  );
};

// A broken symlink or inaccessible path still blocks a move.
const missingEntry = (folder) =>
  lstat(folder).then(
    () => false,
    (error) => error.code === "ENOENT",
  );

async function moveToDedicatedRoot(catalog, project, owner, original, target) {
  const source = project.path;
  const root = path.dirname(target);
  const isName = (name) =>
    isKindFolderName(name, { owner, projectId: project.id });
  const moved = await verifyManagedFolder(source, original, isName);
  if (moved) {
    if (!(await missingEntry(target))) return;
    await mkdir(root, { recursive: true });
    await rename(source, target);
  } else {
    // Recover a Host exit between the rename and the catalog commit.
    if (!(await missingEntry(source))) return;
    if (!(await verifyManagedFolder(target, root, isName))) return;
  }
  try {
    const result = await catalog.applyChanges({
      projects: [{ ...project, path: target }],
    });
    if (!result.projectIds.includes(project.id))
      throw new Error("Project path was refused.");
  } catch (error) {
    if (moved && (await missingEntry(source))) await rename(target, source);
    throw error;
  }
}

/**
 * Run under the Host's state lock, before serving clients or resuming turns.
 * Move only cataloged folders owned by this database. A locked folder or
 * name collision leaves the Project usable at its original path.
 * @param {ReturnType<typeof import("./catalog.js").createHostCatalog>} catalog
 */
export async function migrateDedicatedFolders(catalog, home = os.homedir()) {
  const owner = await defaultManagedFolderOwner();
  if (!owner) return;
  for (const kind of dedicatedFolders.keys()) {
    const original = defaultKindRoot(kind, home);
    if (!(await exists(original))) continue;
    const inOriginal = (folder) => samePath(path.dirname(folder), original);
    const paths = await catalog.listProjectPaths();
    if (!paths.some(inOriginal)) continue;
    const root = getKindFolderRoot(kind, home);
    const parent = await nearestExistingFolder(root);
    if (parent && (await defaultFindGitTopLevel(parent))) continue;
    const claimed = new Set(paths.map(pathKey));
    const { projects } = await catalog.list();
    for (const project of projects) {
      if (
        projectKindOf(project.standalone) !== kind ||
        !PROJECT_ID_PATTERN.test(project.id) ||
        !inOriginal(project.path)
      )
        continue;
      const source = project.path;
      const target = path.join(root, path.basename(source));
      if (claimed.has(pathKey(target))) continue;
      try {
        await moveToDedicatedRoot(catalog, project, owner, original, target);
      } catch (error) {
        console.warn(
          `Unable to move managed folder ${source} to ${target}.`,
          error,
        );
      }
    }
  }
}

// Keep each candidate's root and ownership predicate for the final
// realpath check. A successful scan alone never authorizes removal.
async function collectSweepCandidates(home, kinds, tag) {
  /** @type {{ folder: string, root: string, kind: "chat" | "client-kinds", isName: (name: string) => boolean }[]} */
  const candidates = [];
  const kindSet = new Set(kinds);

  const scanRoot = async (root, kind, isName) => {
    for (const entry of await listDirEntries(root)) {
      if (entry.isDirectory() && isName(entry.name)) {
        candidates.push({
          folder: path.join(root, entry.name),
          isName,
          kind,
          root,
        });
      }
    }
  };

  if (kindSet.has(CHAT_KIND)) {
    try {
      await scanRoot(getChatFoldersRoot(home), CHAT_KIND, (name) =>
        isChatFolderName(name, tag),
      );
    } catch (error) {
      console.warn("Unable to scan chat folders for cleanup.", error);
    }
  }

  if (kindSet.has("client-kinds")) {
    const scanKind = async (root) => {
      try {
        await scanRoot(root, "client-kinds", (name) =>
          isKindFolderName(name, { owner: tag }),
        );
      } catch (error) {
        console.warn(`Unable to scan ${root} for cleanup.`, error);
      }
    };
    for (const kind of dedicatedFolders.keys()) {
      await scanKind(getKindFolderRoot(kind, home));
    }
    try {
      for (const kind of await listDirEntries(getKindFoldersRoot(home))) {
        if (!kind.isDirectory() || !isClientFolderKind(kind.name)) continue;
        await scanKind(defaultKindRoot(kind.name, home));
      }
    } catch (error) {
      console.warn("Unable to scan client-kind folders for cleanup.", error);
    }
  }
  return candidates;
}

async function canSweep({ folder, kind }, owned, now, graceMs) {
  if (owned.has(normalizeProjectPathKey(folder))) return false;
  if (kind === CHAT_KIND && convertingFolders.has(pathKey(folder)))
    return false;
  const stats = await lstat(folder).catch(() => null);
  if (!stats?.isDirectory() || now - stats.mtimeMs < graceMs) return false;
  const contents = await readdir(folder);
  return kind === CHAT_KIND
    ? contents.every((name) => CHAT_DISPOSABLE_ENTRIES.has(name))
    : contents.length === 0;
}

/**
 * Removes this host's orphaned Managed folders across all kinds (or the
 * requested subset): `chat` (empty or only `node_modules`) and `client-kinds`
 * (empty folders). Every candidate passes `verifyManagedFolder` (including
 * `realpath`) before removal, and one failing folder or root never stops the
 * rest of the sweep.
 * @param {{ listProjectPaths?: () => Promise<string[]>, list?: () => Promise<{ projects: unknown[] }> }} catalog
 * @param {{
 *   kinds?: ("chat" | "client-kinds")[],
 *   home?: string,
 *   now?: number,
 *   graceMs?: number,
 *   owner?: string | null,
 * }} [options]
 * @returns {Promise<string[]>} the folders removed
 */
export async function sweepManagedFolders(
  catalog,
  {
    kinds = [CHAT_KIND, "client-kinds"],
    home = os.homedir(),
    now = Date.now(),
    graceMs = MANAGED_FOLDER_SWEEP_GRACE_MS,
    owner,
  } = {},
) {
  const removed = [];
  let tag;
  try {
    tag = owner ?? (await defaultManagedFolderOwner());
  } catch (error) {
    console.warn("Unable to resolve managed folder owner.", error);
    return removed;
  }
  if (!tag) return removed;

  const candidates = await collectSweepCandidates(home, kinds, tag);
  if (candidates.length === 0) return removed;
  let owned;
  try {
    owned = await readOwnedProjectKeys(catalog);
  } catch (error) {
    console.warn("Unable to read catalog paths for folder cleanup.", error);
    return removed;
  }

  for (const candidate of candidates) {
    const { folder, root, isName } = candidate;
    try {
      if (!(await canSweep(candidate, owned, now, graceMs))) continue;
      const verified = await verifyManagedFolder(folder, root, isName);
      if (!verified) continue;
      await rm(verified, { force: true, recursive: true });
      removed.push(folder);
    } catch (error) {
      console.warn(`Unable to clean up managed folder ${folder}.`, error);
    }
  }
  return removed;
}

// ── Chat folder restore & conversion to a user Project ───────────────

/**
 * Recreates a chat folder that has gone missing, so its chats can run again.
 * Only a folder directly under the chat folders root is recreated.
 * @param {string} projectPath
 * @param {{ home?: string }} [options]
 */
export async function restoreChatFolder(
  projectPath,
  { home = os.homedir() } = {},
) {
  if (typeof projectPath !== "string" || !projectPath.trim()) return false;
  const root = getChatFoldersRoot(home);
  const folder = path.resolve(projectPath);
  if (
    normalizeProjectPathKey(path.dirname(folder)) !==
    normalizeProjectPathKey(root)
  ) {
    return false;
  }
  if (convertingFolders.has(pathKey(folder))) return false;
  if (await exists(folder)) return false;
  await mkdir(root, { recursive: true });
  try {
    await mkdir(folder);
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
  return true;
}

/**
 * Moves `from` to `to`, which must not exist. Same-device rename or cross-device
 * claim + copy + deferred commit/undo.
 * @param {string} from
 * @param {string} to
 * @param {{ move?: typeof rename }} [options]
 */
const moveFolder = async (from, to, { move = rename } = {}) => {
  try {
    await move(from, to);
    return {
      commit: async () => {},
      undo: () => move(to, from),
    };
  } catch (error) {
    if (error?.code !== "EXDEV") throw error;
  }
  try {
    await mkdir(to);
  } catch (error) {
    if (error?.code === "EEXIST") {
      throw new ManagedFolderError("exists", `${to} already exists.`);
    }
    throw error;
  }
  try {
    for (const name of await readdir(from)) {
      await cp(path.join(from, name), path.join(to, name), {
        errorOnExist: true,
        force: false,
        recursive: true,
        verbatimSymlinks: true,
      });
    }
  } catch (error) {
    await rm(to, { force: true, recursive: true }).catch(() => {});
    throw error;
  }
  return {
    commit: () =>
      rm(from, { force: true, recursive: true }).catch((error) => {
        console.warn(
          `Unable to remove ${from} after copying it to ${to}.`,
          error,
        );
      }),
    undo: () => rm(to, { force: true, recursive: true }),
  };
};

/**
 * Moves one of this host's chat folders to `destination` outside the chat
 * folder root. Until `commit` or `moveBack`, the folder is reserved.
 * @param {string} folder
 * @param {string} destination
 * @param {{ home?: string, owner?: string | null, move?: typeof rename }} [options]
 */
export async function moveChatFolder(
  folder,
  destination,
  { home = os.homedir(), owner, move } = {},
) {
  const tag = owner ?? (await defaultManagedFolderOwner());
  const root = path.resolve(getChatFoldersRoot(home));
  const source = path.resolve(folder);
  if (convertingFolders.has(pathKey(source))) {
    throw new ManagedFolderError("in-use", `${source} is already being moved.`);
  }
  const verifiedSource = tag
    ? await verifyManagedFolder(source, root, (name) =>
        isChatFolderName(name, tag),
      )
    : null;
  if (!verifiedSource) {
    throw new ManagedFolderError(
      "not-chat-folder",
      `${source} is not one of this host's chat folders.`,
    );
  }
  const target = resolveHostDirectory(destination, home);
  const parent = path.dirname(target);
  const parentStats = await stat(parent).catch(() => null);
  if (!parentStats?.isDirectory()) {
    throw new ManagedFolderError("no-parent", `No folder at ${parent}.`);
  }
  const realTarget = path.join(await realpath(parent), path.basename(target));
  const realRoot = await realpath(root).catch(() => root);
  if (
    [target, realTarget].some(
      (candidate) =>
        isWithin(root, candidate) ||
        isWithin(realRoot, candidate) ||
        isWithin(verifiedSource, candidate),
    )
  ) {
    throw new ManagedFolderError(
      "inside-chats",
      `Choose a folder outside ${root}.`,
    );
  }
  if (await lstat(target).catch(() => null)) {
    throw new ManagedFolderError("exists", `${target} already exists.`);
  }

  const key = pathKey(source);
  convertingFolders.add(key);
  let moved;
  try {
    moved = await moveFolder(source, target, { move });
  } catch (error) {
    convertingFolders.delete(key);
    if (["EBUSY", "EPERM", "EACCES"].includes(error?.code)) {
      throw new ManagedFolderError(
        "in-use",
        `Unable to move ${source} to ${target}: a file in it may be open in another program (${error.code}).`,
      );
    }
    if (["EEXIST", "ENOTEMPTY"].includes(error?.code)) {
      throw new ManagedFolderError("exists", `${target} already exists.`);
    }
    throw error;
  }
  const release = () => convertingFolders.delete(key);
  return {
    path: target,
    commit: () => moved.commit().finally(release),
    moveBack: () => moved.undo().finally(release),
  };
}

// ── Thin kind-specific entry points (for tests & direct callers) ─────

export const createChatFolder = (options) =>
  createProjectFolder({ ...options, kind: CHAT_KIND });

export const createKindFolder = async (options) => {
  if (!isClientFolderKind(options?.kind)) {
    throw new ManagedFolderError(
      "bad-kind",
      `${options?.kind} has no folders.`,
    );
  }
  return createProjectFolder(options);
};

export const removeChatFolders = (folders, options) =>
  removeManagedFolders(
    Array.isArray(folders)
      ? folders.map((folder) => ({ kind: CHAT_KIND, path: folder }))
      : [],
    options,
  );

export const removeKindFolders = (folders, options) =>
  removeManagedFolders(folders, options);

export const sweepChatFolders = (catalog, options) =>
  sweepManagedFolders(catalog, { ...options, kinds: [CHAT_KIND] });

export const sweepKindFolders = (catalog, options) =>
  sweepManagedFolders(catalog, { ...options, kinds: ["client-kinds"] });

export const KIND_FOLDER_SWEEP_GRACE_MS = MANAGED_FOLDER_SWEEP_GRACE_MS;
