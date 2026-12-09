// Managed folders (GLOSSARY.md): Project folders the Host makes and removes
// with the Project. A standalone chat's chat folder (`chat`), a Bot's home
// (`bot`) and the folder of a Project of a client's own kind are all owned
// here behind one lifecycle: create, verify, remove, sweep, restore and move.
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
  isBuiltInKind,
  isProjectKind,
} from "@dream/protocol/project-kinds.js";
import { resolveHostDirectory } from "../api/host-directory-routes.js";
import { runGitCommand } from "../api/project-git/core.js";

/** How many hex characters of the database path's hash tag a folder. */
const OWNER_TAG_LENGTH = 8;

/** How many characters of an id name a Managed folder. */
const ID_PREFIX_LENGTH = 8;

/** A Project id a client-kind folder may be named for: at least 8 chars. */
const PROJECT_ID_PATTERN = /^[A-Za-z0-9-]{8,}$/;

/** The longest slug of a Project's or Bot's name in its folder's name. */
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
    return getManagedFolderOwner(resolveStateDatabasePath());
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

/** A Project's or Bot's name as the start of a folder name. */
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

/** The folder that holds every bot home on this host. */
export const getBotHomesRoot = (home = os.homedir()) =>
  path.join(home, ".dream", "bots");

/** The folder that holds every client kind's folders on this host. */
export const getKindFoldersRoot = (home = os.homedir()) =>
  path.join(home, ".dream", "projects");

/**
 * The folder that holds the folders of Projects of a client's `kind`.
 * @param {string} kind
 * @param {string} [home]
 */
export const getKindFolderRoot = (kind, home = os.homedir()) =>
  path.join(getKindFoldersRoot(home), kind);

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
 * A bot home's name: the slug of the Bot's name, the start of its id and
 * the owner tag, e.g. `research-bot-1a2b3c4d-9f8e7d6c`.
 * @param {string} botId
 * @param {string | null | undefined} name
 * @param {string} owner
 */
export const getBotHomeName = (botId, name, owner) =>
  `${slugOfName(name, "bot")}-${botId.slice(0, ID_PREFIX_LENGTH)}-${owner}`;

/**
 * A client kind's folder name: the slug of the Project's name, the start of
 * its id and the owner tag, e.g. `meeting-notes-1a2b3c4d-9f8e7d6c`.
 * @param {string} projectId
 * @param {string | null | undefined} name
 * @param {string} owner
 */
export const getKindFolderName = (projectId, name, owner) =>
  `${slugOfName(name, "project")}-${projectId.slice(0, ID_PREFIX_LENGTH)}-${owner}`;

/** Whether `kind` gets client-kind folders under `~/.dream/projects/<kind>`. */
const isClientFolderKind = (kind) =>
  isProjectKind(kind) && !isBuiltInKind(kind);

/** Whether `name` is a chat folder made by `owner`. */
const isChatFolderName = (name, owner) =>
  typeof name === "string" &&
  /^\d{4}-\d{2}-\d{2}-[A-Za-z0-9-]{1,8}-[0-9a-f]+$/.test(name) &&
  name.endsWith(`-${owner}`);

/** Whether `name` is a bot home made by `owner` (for `botId` when given). */
const isBotHomeName = (name, { botId, owner }) =>
  typeof name === "string" &&
  /^[a-z0-9-]+$/.test(name) &&
  name.endsWith(
    botId ? `-${botId.slice(0, ID_PREFIX_LENGTH)}-${owner}` : `-${owner}`,
  );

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

/**
 * Whether `folder` reads as a bot home this host made (path text only;
 * mutations always call `verifyBotHome` / `verifyManagedFolder`).
 * @param {string} folder
 * @param {{ home?: string, owner?: string | null, botId?: string }} options
 */
export const isOwnBotHome = (folder, { home = os.homedir(), owner, botId }) => {
  if (typeof folder !== "string" || !folder.trim() || !owner) return false;
  const resolved = path.resolve(folder);
  return (
    normalizeProjectPathKey(path.dirname(resolved)) ===
      normalizeProjectPathKey(getBotHomesRoot(home)) &&
    isBotHomeName(path.basename(resolved), { botId, owner })
  );
};

const normalizeBotHomeName = (name) =>
  process.platform === "win32" || process.platform === "darwin"
    ? name.toLowerCase()
    : name;

/**
 * The real path of a bot home this host made, or null otherwise.
 * @param {string} folder
 * @param {{ home?: string, owner: string, botId?: string }} options
 */
export const verifyBotHome = (folder, { home = os.homedir(), owner, botId }) =>
  owner
    ? verifyManagedFolder(folder, getBotHomesRoot(home), (name) =>
        isBotHomeName(normalizeBotHomeName(name), { botId, owner }),
      )
    : Promise.resolve(null);

// ── Unified kind-parameterized lifecycle ─────────────────────────────

/**
 * Creates a Managed folder for a Project of `kind` (`chat`, `bot`, or a
 * client kind) and returns its path.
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
  if (kind === BOT_KIND) {
    return createManagedFolder({
      files,
      findGitTopLevel,
      folders: folders.length ? folders : ["memory", "workspace"],
      name: getBotHomeName(projectId, name, tag),
      root: getBotHomesRoot(home),
      unavailable: "Bots",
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
 * Removes Managed folders of removed Projects (`chat`, `bot`, or client
 * kinds), files and all. Any path that is not a verified real folder owned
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
      entry.kind === BOT_KIND &&
      typeof entry.id === "string" &&
      entry.id.trim()
    ) {
      root = getBotHomesRoot(home);
      isName = (name) =>
        isBotHomeName(normalizeBotHomeName(name), {
          botId: entry.id,
          owner: tag,
        });
    } else if (
      isClientFolderKind(entry.kind) &&
      typeof entry.id === "string" &&
      PROJECT_ID_PATTERN.test(entry.id)
    ) {
      root = getKindFolderRoot(entry.kind, home);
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

/**
 * Removes a Bot's home and everything in it, refusing any path that is not a
 * verified bot home owned by this host for `botId`. True when removed, false
 * when missing.
 * @param {string} folder
 * @param {{ botId: string, home?: string, owner?: string | null }} options
 */
export async function removeBotHome(
  folder,
  { botId, home = os.homedir(), owner },
) {
  const tag = owner ?? (await defaultManagedFolderOwner());
  if (!(await exists(folder))) return false;
  const verified = tag
    ? await verifyBotHome(folder, { botId, home, owner: tag })
    : null;
  if (!verified) {
    throw new ManagedFolderError(
      "not-a-bot-home",
      `${folder} is not a bot home this host made.`,
    );
  }
  await rm(verified, { force: true, recursive: true });
  return true;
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

/**
 * Removes this host's orphaned Managed folders across all kinds (or the
 * requested subset): `chat` (empty or only `node_modules`), `bot` (any
 * unowned home past grace), and `client-kinds` (empty folders). Every
 * candidate passes `verifyManagedFolder` (including `realpath`) before removal,
 * and one failing folder or root never stops the rest of the sweep.
 * @param {{ listProjectPaths?: () => Promise<string[]>, list?: () => Promise<{ projects: unknown[] }> }} catalog
 * @param {{
 *   kinds?: ("chat" | "bot" | "client-kinds")[],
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
    kinds = [CHAT_KIND, BOT_KIND, "client-kinds"],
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

  /** @type {{ folder: string, root: string, kind: "chat" | "bot" | "client-kinds", isName: (name: string) => boolean }[]} */
  const candidates = [];
  const kindSet = new Set(kinds);

  if (kindSet.has(CHAT_KIND)) {
    try {
      const root = getChatFoldersRoot(home);
      const isName = (name) => isChatFolderName(name, tag);
      for (const entry of await listDirEntries(root)) {
        if (entry.isDirectory() && isName(entry.name)) {
          candidates.push({
            folder: path.join(root, entry.name),
            isName,
            kind: CHAT_KIND,
            root,
          });
        }
      }
    } catch (error) {
      console.warn("Unable to scan chat folders for cleanup.", error);
    }
  }

  if (kindSet.has(BOT_KIND)) {
    try {
      const root = getBotHomesRoot(home);
      const isName = (name) =>
        /^[a-z0-9-]+-[0-9a-f]{8}-/.test(name) &&
        isBotHomeName(name, { owner: tag });
      for (const entry of await listDirEntries(root)) {
        if (entry.isDirectory() && isName(entry.name)) {
          candidates.push({
            folder: path.join(root, entry.name),
            isName: (name) =>
              isBotHomeName(normalizeBotHomeName(name), { owner: tag }),
            kind: BOT_KIND,
            root,
          });
        }
      }
    } catch (error) {
      console.warn("Unable to scan bot homes for cleanup.", error);
    }
  }

  if (kindSet.has("client-kinds")) {
    try {
      for (const kindEntry of await listDirEntries(getKindFoldersRoot(home))) {
        if (!kindEntry.isDirectory() || !isClientFolderKind(kindEntry.name)) {
          continue;
        }
        const root = getKindFolderRoot(kindEntry.name, home);
        const isName = (name) => isKindFolderName(name, { owner: tag });
        for (const entry of await listDirEntries(root)) {
          if (entry.isDirectory() && isName(entry.name)) {
            candidates.push({
              folder: path.join(root, entry.name),
              isName,
              kind: "client-kinds",
              root,
            });
          }
        }
      }
    } catch (error) {
      console.warn("Unable to scan client-kind folders for cleanup.", error);
    }
  }

  if (candidates.length === 0) return removed;
  let owned;
  try {
    owned = await readOwnedProjectKeys(catalog);
  } catch (error) {
    console.warn("Unable to read catalog paths for folder cleanup.", error);
    return removed;
  }

  for (const { folder, isName, kind, root } of candidates) {
    try {
      if (owned.has(normalizeProjectPathKey(folder))) continue;
      if (kind === CHAT_KIND && convertingFolders.has(pathKey(folder)))
        continue;
      const stats = await lstat(folder).catch(() => null);
      if (!stats?.isDirectory() || now - stats.mtimeMs < graceMs) continue;
      if (kind === CHAT_KIND) {
        const contents = await readdir(folder);
        if (!contents.every((name) => CHAT_DISPOSABLE_ENTRIES.has(name))) {
          continue;
        }
      } else if (kind === "client-kinds") {
        if ((await readdir(folder)).length > 0) continue;
      }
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

export const sweepBotHomes = (catalog, options) =>
  sweepManagedFolders(catalog, { ...options, kinds: [BOT_KIND] });

export const sweepKindFolders = (catalog, options) =>
  sweepManagedFolders(catalog, { ...options, kinds: ["client-kinds"] });

export const KIND_FOLDER_SWEEP_GRACE_MS = MANAGED_FOLDER_SWEEP_GRACE_MS;
