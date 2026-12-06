// Managed folders (GLOSSARY.md): Project folders the Host makes and removes
// with the Project. A standalone chat's chat folder, a Bot's home and the
// folder of a Project of a client's own kind are all made here.
//
// Every host on a machine shares the roots under `~/.dream`, but each has
// its own state database, so a folder's name ends with its database's owner
// tag: a host removes only folders it made, never another database's (the
// installed app beside a dev build, or a test host).
//
// A root must not be inside a git checkout: agents would read that
// repository's instructions and git would report its status, so creating a
// folder there is refused.
//
// A Project of a client's kind (@dream/protocol/project-kinds.js) gets its folder
// under `~/.dream/projects/<kind>/`, named `<slug>-<id8>-<owner>`: the slug
// of the Project's name, the start of its id and the owner tag. Removing
// the Project removes the folder, files included, but only a real folder
// directly under its kind's root that carries this host's tag and the
// Project's id.
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeProjectPathKey } from "@dream/protocol/catalog-entries.js";
import { isBuiltInKind, isProjectKind } from "@dream/protocol/project-kinds.js";
import { runGitCommand } from "../api/project-git/core.js";

/** How many hex characters of the database path's hash tag a folder. */
const OWNER_TAG_LENGTH = 8;

/** How many characters of the Project id name a kind's folder. */
const PROJECT_ID_PREFIX_LENGTH = 8;

/** A Project id a folder may be named for: its first 8 characters name it. */
const PROJECT_ID_PATTERN = /^[A-Za-z0-9-]{8,}$/;

/** The longest slug of a Project's name in its folder's name. */
const SLUG_LENGTH = 32;

/** The most seed files a new folder may be given. */
export const SEED_FILES_MAX = 100;

/** The most a new folder's seed files may hold together, in bytes. */
export const SEED_FILES_MAX_BYTES = 1024 * 1024;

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
    return getManagedFolderOwner(resolveStateDatabasePath());
  } catch {
    return null;
  }
};

/** Why a Managed folder cannot be created or removed; the message is shown. */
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

/**
 * Seed files as relative paths and their text, refusing a path that leaves
 * the folder and more than the limits allow.
 * @param {unknown} files
 * @param {new (code: string, message: string) => Error} ErrorClass
 * @returns {[string, string][]}
 */
const seedEntries = (files, ErrorClass) => {
  if (files === undefined || files === null) return [];
  if (typeof files !== "object" || Array.isArray(files)) {
    throw new ErrorClass("bad-seed", "Seed files must be an object.");
  }
  const entries = Object.entries(files);
  if (entries.length > SEED_FILES_MAX) {
    throw new ErrorClass(
      "bad-seed",
      `A folder may be seeded with at most ${SEED_FILES_MAX} files.`,
    );
  }
  let bytes = 0;
  const seen = new Set();
  return entries.map(([relative, text]) => {
    // Without `./` or a trailing separator: the file's own path.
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
      throw new ErrorClass(
        "bad-seed",
        `${relative} is not a file inside the folder.`,
      );
    }
    seen.add(key);
    bytes += Buffer.byteLength(text);
    if (bytes > SEED_FILES_MAX_BYTES) {
      throw new ErrorClass(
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
 *   ErrorClass?: new (code: string, message: string) => Error,
 * }} options
 *   `unavailable`: what is unavailable when the root is inside git
 *   ("Chats"), for the refusal's message. `ErrorClass`: the error each
 *   refusal is (`inside-git`, `exists`, `bad-seed`).
 * @returns {Promise<{ path: string }>}
 */
export async function createManagedFolder({
  root,
  name,
  folders = [],
  files = null,
  findGitTopLevel = defaultFindGitTopLevel,
  unavailable,
  ErrorClass = ManagedFolderError,
}) {
  const seeds = seedEntries(files, ErrorClass);
  const existing = await nearestExistingFolder(root);
  const topLevel = existing ? await findGitTopLevel(existing) : null;
  if (topLevel) {
    throw new ErrorClass(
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
      throw new ErrorClass("exists", `${folder} already exists.`);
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
    // One seed file standing where another needs a folder.
    if (["EEXIST", "ENOTDIR", "EISDIR"].includes(error?.code)) {
      throw new ErrorClass(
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
 * `isName`; null otherwise. Nothing else is ever removed as a Managed
 * folder.
 * @param {string} folder
 * @param {string} root
 * @param {(name: string) => boolean} isName
 */
export const verifyManagedFolder = async (folder, root, isName) => {
  const resolved = path.resolve(folder);
  const name = path.basename(resolved);
  if (!isName(name)) return null;
  if (!samePath(path.dirname(resolved), path.resolve(root))) return null;
  const stats = await lstat(resolved).catch(() => null);
  if (!stats?.isDirectory() || stats.isSymbolicLink()) return null;
  // A linked `.dream` or root may point anywhere: compare where the
  // folder really is with where the root really is.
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

// ── Folders of a client's kinds ──────────────────────────────────────

/** The folder that holds every kind's folders on this host. */
export const getKindFoldersRoot = (home = os.homedir()) =>
  path.join(home, ".dream", "projects");

/**
 * The folder that holds the folders of Projects of `kind`.
 * @param {string} kind
 * @param {string} [home]
 */
export const getKindFolderRoot = (kind, home = os.homedir()) =>
  path.join(getKindFoldersRoot(home), kind);

/** A Project's name as the start of a folder name, or `project`. */
export const slugOfName = (name) =>
  String(name ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_LENGTH)
    .replace(/-+$/g, "") || "project";

/**
 * A kind's folder name: the slug of the Project's name, the start of its id
 * and the owner tag, e.g. `meeting-notes-1a2b3c4d-9f8e7d6c`.
 * @param {string} projectId
 * @param {string | null | undefined} name
 * @param {string} owner
 */
export const getKindFolderName = (projectId, name, owner) =>
  `${slugOfName(name)}-${projectId.slice(0, PROJECT_ID_PREFIX_LENGTH)}-${owner}`;

/** Whether `kind` gets folders of its own: a client's kind, not a built-in one. */
const isFolderKind = (kind) => isProjectKind(kind) && !isBuiltInKind(kind);

/**
 * Creates the Managed folder of a new Project of `kind` (a client's kind,
 * not `chat` or `bot`) and returns its path.
 * @param {{
 *   kind: string,
 *   projectId: string,
 *   name?: string | null,
 *   files?: Record<string, string> | null,
 *   home?: string,
 *   owner?: string | null,
 *   findGitTopLevel?: (folder: string) => Promise<string | null>,
 * }} options
 *   `owner`: this host's tag (getManagedFolderOwner); its database's by
 *   default.
 */
export async function createKindFolder({
  kind,
  projectId,
  name = null,
  files = null,
  home = os.homedir(),
  owner,
  findGitTopLevel,
}) {
  if (!isFolderKind(kind)) {
    throw new ManagedFolderError("bad-kind", `${kind} has no folders.`);
  }
  if (!PROJECT_ID_PATTERN.test(projectId)) {
    throw new ManagedFolderError("bad-id", "projectId must be a Project id.");
  }
  const tag = owner ?? (await defaultManagedFolderOwner());
  if (!tag) throw new Error("No host is configured to own a folder.");
  return createManagedFolder({
    files,
    findGitTopLevel,
    name: getKindFolderName(projectId, name, tag),
    root: getKindFolderRoot(kind, home),
    unavailable: "Projects of this kind",
  });
}

/**
 * Whether `name` is the name of a folder this host (`owner`) made for a
 * Project, of `projectId` when given.
 * @param {string} name
 * @param {{ owner: string, projectId?: string }} options
 */
const isKindFolderName = (name, { owner, projectId }) =>
  /^[a-z0-9-]+-[A-Za-z0-9-]{1,8}-[0-9a-f]+$/.test(name) &&
  name.endsWith(
    projectId
      ? `-${projectId.slice(0, PROJECT_ID_PREFIX_LENGTH)}-${owner}`
      : `-${owner}`,
  );

/**
 * Removes the folders of removed Projects of a client's kind, files and
 * all. A path that is not one of this host's folders for that Project
 * directly under its kind's root (another database's, a folder the user
 * picked, a link) is left alone, and so is one a Project still names
 * (`claimed`, read just before removing). A folder that cannot be removed
 * (a file held open on Windows) is reported and left for the sweep.
 * @param {{ id: string, kind: string, path: string }[]} folders
 * @param {{ claimed?: () => Promise<string[]>, home?: string, owner?: string | null }} [options]
 * @returns {Promise<string[]>} the folders removed
 */
export async function removeKindFolders(
  folders,
  { claimed = async () => [], home = os.homedir(), owner } = {},
) {
  const removed = [];
  if (!Array.isArray(folders) || folders.length === 0) return removed;
  const tag = owner ?? (await defaultManagedFolderOwner());
  if (!tag) return removed;
  const claimedKeys = new Set(
    (await claimed()).map((projectPath) =>
      normalizeProjectPathKey(
        typeof projectPath === "string" ? projectPath : "",
      ),
    ),
  );
  for (const entry of folders) {
    // Only an id a folder can have been named for (createKindFolder).
    if (
      !entry ||
      typeof entry.path !== "string" ||
      !entry.path.trim() ||
      typeof entry.id !== "string" ||
      !PROJECT_ID_PATTERN.test(entry.id) ||
      !isFolderKind(entry.kind)
    ) {
      continue;
    }
    const folder = path.resolve(entry.path);
    if (claimedKeys.has(normalizeProjectPathKey(folder))) continue;
    try {
      const verified = await verifyManagedFolder(
        folder,
        getKindFolderRoot(entry.kind, home),
        (name) => isKindFolderName(name, { owner: tag, projectId: entry.id }),
      );
      if (!verified) continue;
      await rm(verified, { force: true, recursive: true });
      removed.push(folder);
    } catch (error) {
      console.warn(`Unable to remove the folder ${folder}.`, error);
    }
  }
  return removed;
}

/** A folder this young may not have reached the catalog yet. */
export const KIND_FOLDER_SWEEP_GRACE_MS = 60 * 60 * 1000;

/**
 * Removes this host's kind folders no Project names any more and that hold
 * nothing: a creation that never reached the catalog, or a removal that
 * could not finish. A folder with anything in it stays. Only real folders
 * directly under a kind's root named with this host's owner tag, and none
 * younger than the grace period, are considered.
 * @param {{ listProjectPaths: () => Promise<string[]> }} catalog
 * @param {{ home?: string, now?: number, graceMs?: number, owner?: string | null }} [options]
 * @returns {Promise<string[]>} the folders removed
 */
export async function sweepKindFolders(
  catalog,
  {
    home = os.homedir(),
    now = Date.now(),
    graceMs = KIND_FOLDER_SWEEP_GRACE_MS,
    owner,
  } = {},
) {
  const removed = [];
  try {
    const tag = owner ?? (await defaultManagedFolderOwner());
    if (!tag) return removed;
    const listing = async (folder) =>
      readdir(folder, { withFileTypes: true }).catch((error) => {
        if (error?.code === "ENOENT") return [];
        throw error;
      });
    const candidates = [];
    for (const kindEntry of await listing(getKindFoldersRoot(home))) {
      if (!kindEntry.isDirectory() || !isFolderKind(kindEntry.name)) continue;
      const root = getKindFolderRoot(kindEntry.name, home);
      for (const entry of await listing(root)) {
        if (entry.isDirectory() && isKindFolderName(entry.name, { owner: tag }))
          candidates.push({ folder: path.join(root, entry.name), root });
      }
    }
    if (candidates.length === 0) return removed;
    const owned = new Set(
      (await catalog.listProjectPaths()).map((projectPath) =>
        normalizeProjectPathKey(
          typeof projectPath === "string" ? projectPath : "",
        ),
      ),
    );
    for (const { folder, root } of candidates) {
      if (owned.has(normalizeProjectPathKey(folder))) continue;
      const stats = await lstat(folder);
      if (!stats.isDirectory() || now - stats.mtimeMs < graceMs) continue;
      if ((await readdir(folder)).length > 0) continue;
      const verified = await verifyManagedFolder(folder, root, (name) =>
        isKindFolderName(name, { owner: tag }),
      );
      if (!verified) continue;
      await rm(verified, { force: true, recursive: true });
      removed.push(folder);
    }
  } catch (error) {
    console.warn("Unable to clean up project folders.", error);
  }
  return removed;
}
