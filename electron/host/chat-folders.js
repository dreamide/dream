// Chat folders: the folders of standalone chats (GLOSSARY.md, Standalone
// chat). Each standalone chat's Project gets one folder of its own under
// `~/.dream/chats` on its Host, created with the Project, so agents, terminals
// and checkpoints work in it like any Project folder.
//
// Every host on a machine shares that root, but each has its own state
// database, so a folder's name ends with its database's owner tag: a host
// removes only folders it made, never another database's (the installed app
// beside a dev build, or a test host). A purged chat's folder goes with it,
// files included; the sweep clears only empty folders no Project owns.
//
// Converting a chat into a Project moves its folder out of the root to a
// folder the user names (moveChatFolder): the Project is then theirs.
//
// The root must not be inside a git checkout: agents would read that
// repository's instructions and git would report its status, so creating a
// chat folder there is refused.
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
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveHostDirectory } from "../api/host-directory-routes.js";
import { runGitCommand } from "../api/project-git/core.js";
import { normalizeProjectPathKey } from "../shared/persisted-state-codec.js";

/** How many characters of the Project id name its chat folder. */
const PROJECT_ID_PREFIX_LENGTH = 8;

/** How many hex characters of the database path's hash tag a folder. */
const OWNER_TAG_LENGTH = 8;

/**
 * The tag naming which state database made a chat folder.
 * @param {string} databasePath
 */
export const getChatFolderOwner = (databasePath) =>
  createHash("sha256")
    .update(normalizeProjectPathKey(path.resolve(databasePath)))
    .digest("hex")
    .slice(0, OWNER_TAG_LENGTH);

/** This host's owner tag, or null when no host is configured. */
const defaultOwner = async () => {
  try {
    const { resolveStateDatabasePath } = await import("../persisted-state.js");
    return getChatFolderOwner(resolveStateDatabasePath());
  } catch {
    return null;
  }
};

/** The folder that holds every chat folder on this host. */
export const getChatFoldersRoot = (home = os.homedir()) =>
  path.join(home, ".dream", "chats");

const pad = (value) => String(value).padStart(2, "0");

/**
 * A chat folder's name: the host's local date, the start of the Project id
 * and the owner tag, e.g. `2026-11-16-1a2b3c4d-9f8e7d6c`.
 * @param {string} projectId
 * @param {Date} date
 * @param {string} owner
 */
export const getChatFolderName = (projectId, date, owner) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${projectId.slice(0, PROJECT_ID_PREFIX_LENGTH)}-${owner}`;

/** Why a chat folder cannot be created or moved; the message is shown. */
export class ChatFolderError extends Error {
  /**
   * @param {"inside-git" | "exists" | "not-chat-folder" | "inside-chats" | "no-parent" | "in-use"} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "ChatFolderError";
    this.code = code;
  }
}

const exists = async (folder) => {
  try {
    await stat(folder);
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
const defaultFindGitTopLevel = async (folder) => {
  const result = await runGitCommand(folder, ["rev-parse", "--show-toplevel"], {
    allowFailure: true,
  });
  const topLevel = result.ok ? result.stdout.trim() : "";
  return topLevel || null;
};

/**
 * Refuses when the chat folder root is inside a git work tree.
 * @param {string} root
 * @param {(folder: string) => Promise<string | null>} findGitTopLevel
 */
const assertOutsideGit = async (root, findGitTopLevel) => {
  const existing = await nearestExistingFolder(root);
  if (!existing) return;
  const topLevel = await findGitTopLevel(existing);
  if (topLevel) {
    throw new ChatFolderError(
      "inside-git",
      `Chats are unavailable because ${root} is inside the Git repository at ${path.normalize(topLevel)}.`,
    );
  }
};

/**
 * Creates the chat folder of a new standalone project and returns its path.
 * The leaf is created non-recursively, so a folder that already exists is
 * never handed out twice.
 * @param {{
 *   projectId: string,
 *   home?: string,
 *   now?: Date,
 *   owner?: string | null,
 *   findGitTopLevel?: (folder: string) => Promise<string | null>,
 * }} options
 *   `owner`: this host's tag (getChatFolderOwner); its database's by default.
 */
export async function createChatFolder({
  projectId,
  home = os.homedir(),
  now = new Date(),
  owner,
  findGitTopLevel = defaultFindGitTopLevel,
}) {
  const tag = owner ?? (await defaultOwner());
  if (!tag) throw new Error("No host is configured to own a chat folder.");
  const root = getChatFoldersRoot(home);
  await assertOutsideGit(root, findGitTopLevel);
  await mkdir(root, { recursive: true });
  const folder = path.join(root, getChatFolderName(projectId, now, tag));
  try {
    await mkdir(folder);
  } catch (error) {
    if (error?.code === "EEXIST") {
      throw new ChatFolderError("exists", `${folder} already exists.`);
    }
    throw error;
  }
  return { path: folder };
}

/**
 * Recreates a chat folder that has gone missing (a sweep, or the user, may
 * have removed it while empty), so its chats can run again. Only a folder
 * directly under the root is recreated: any other path is a folder the user
 * picked and is never made. True when it was recreated.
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

/** The same path, compared as the filesystem compares it. */
const samePath = (left, right) =>
  process.platform === "win32" || process.platform === "darwin"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;

/**
 * Whether `folder` is one of this host's chat folders: a real folder (not a
 * symlink or junction) directly inside the root's real location, named as
 * getChatFolderName names one with `owner`'s tag. Nothing else is ever
 * removed as a chat folder.
 * @param {string} folder
 * @param {string} owner
 * @param {string} root
 */
const isOwnedChatFolder = async (folder, owner, root) => {
  // The id part allows what a Project id may start with
  // (chat-folder-routes.js).
  const name = path.basename(folder);
  if (!/^\d{4}-\d{2}-\d{2}-[A-Za-z0-9-]{1,8}-[0-9a-f]+$/.test(name)) {
    return false;
  }
  if (!name.endsWith(`-${owner}`)) return false;
  if (!samePath(path.dirname(folder), root)) return false;
  const stats = await lstat(folder).catch(() => null);
  if (!stats?.isDirectory()) return false;
  // A linked `.dream` or `chats` may point anywhere: compare where the
  // folder really is with where the root really is.
  const [realFolder, realRoot] = await Promise.all([
    realpath(folder).catch(() => null),
    realpath(root).catch(() => null),
  ]);
  return Boolean(
    realFolder &&
      realRoot &&
      samePath(path.dirname(realFolder), realRoot) &&
      samePath(path.basename(realFolder), name),
  );
};

/**
 * Removes the chat folders of purged standalone chats, with everything in
 * them: the folder is the chat's and goes with it. A path that is not one
 * of this host's chat folders (another database's, a folder the user
 * picked, a symlink) is left alone, and so is one a Project still names
 * (`claimed`, read just before removing). A folder that cannot be removed
 * (a file held open on Windows) is reported and left for the user.
 * @param {string[]} folders
 * @param {{ claimed?: () => Promise<string[]>, home?: string, owner?: string | null }} [options]
 *   `owner`: this host's tag (getChatFolderOwner); its database's by default.
 * @returns {Promise<string[]>} the folders removed
 */
export async function removeChatFolders(
  folders,
  { claimed = async () => [], home = os.homedir(), owner } = {},
) {
  const removed = [];
  if (!Array.isArray(folders) || folders.length === 0) return removed;
  const tag = owner ?? (await defaultOwner());
  if (!tag) return removed;
  const root = path.resolve(getChatFoldersRoot(home));
  const claimedKeys = new Set(
    (await claimed()).map((projectPath) =>
      normalizeProjectPathKey(
        typeof projectPath === "string" ? projectPath : "",
      ),
    ),
  );
  for (const value of folders) {
    if (typeof value !== "string" || !value.trim()) continue;
    const folder = path.resolve(value);
    if (claimedKeys.has(normalizeProjectPathKey(folder))) continue;
    if (convertingFolders.has(pathKey(folder))) continue;
    try {
      if (!(await isOwnedChatFolder(folder, tag, root))) continue;
      await rm(folder, { force: true, recursive: true });
      removed.push(folder);
    } catch (error) {
      console.warn(`Unable to remove the chat folder ${folder}.`, error);
    }
  }
  return removed;
}

/** A folder this young may not have reached the catalog yet. */
export const CHAT_FOLDER_SWEEP_GRACE_MS = 60 * 60 * 1000;

/** What a folder may hold and still be removed: nothing an agent made. */
const DISPOSABLE_ENTRIES = new Set(["node_modules"]);

/**
 * Removes this host's chat folders no Project owns any more and that hold
 * nothing worth keeping (empty, or only `node_modules`). Only folders named
 * with this host's owner tag are considered: the catalog speaks for its own
 * database, so another database's folders (and older untagged ones) are
 * never touched. A folder with anything else in it is the user's and stays.
 * Folders younger than the grace period are skipped, since a new chat's
 * folder exists before its Project reaches the catalog. Only real folders
 * directly under the root are considered; symlinks are never followed.
 * @param {{ list: () => Promise<{ projects: unknown[] }> }} catalog
 * @param {{ home?: string, now?: number, graceMs?: number, owner?: string | null }} [options]
 *   `owner`: this host's tag (getChatFolderOwner); its database's by default.
 * @returns {Promise<string[]>} the folders removed
 */
export async function sweepChatFolders(
  catalog,
  {
    home = os.homedir(),
    now = Date.now(),
    graceMs = CHAT_FOLDER_SWEEP_GRACE_MS,
    owner,
  } = {},
) {
  const root = getChatFoldersRoot(home);
  const removed = [];
  try {
    const tag = owner ?? (await defaultOwner());
    if (!tag) return removed;
    const entries = await readdir(root, { withFileTypes: true }).catch(
      (error) => {
        if (error?.code === "ENOENT") return [];
        throw error;
      },
    );
    const folders = entries.filter(
      (entry) => entry.isDirectory() && entry.name.endsWith(`-${tag}`),
    );
    if (folders.length === 0) return removed;

    const projectPaths = catalog.listProjectPaths
      ? await catalog.listProjectPaths()
      : (await catalog.list()).projects.map((project) =>
          typeof project?.path === "string" ? project.path : "",
        );
    const owned = new Set(
      projectPaths.map((projectPath) =>
        normalizeProjectPathKey(
          typeof projectPath === "string" ? projectPath : "",
        ),
      ),
    );
    for (const entry of folders) {
      const folder = path.join(root, entry.name);
      if (owned.has(normalizeProjectPathKey(folder))) continue;
      const stats = await lstat(folder);
      if (!stats.isDirectory() || now - stats.mtimeMs < graceMs) continue;
      const contents = await readdir(folder);
      if (!contents.every((name) => DISPOSABLE_ENTRIES.has(name))) continue;
      await rm(folder, { force: true, recursive: true });
      removed.push(folder);
    }
  } catch (error) {
    console.warn("Unable to clean up chat folders.", error);
  }
  return removed;
}

/**
 * The chat folders being converted right now. Nothing recreates one
 * (restoreChatFolder) or removes one (removeChatFolders) meanwhile.
 * @type {Set<string>}
 */
const convertingFolders = new Set();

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

/**
 * Moves `from` to `to`, which must not exist. On one device it is a
 * rename, which never replaces a folder with anything in it. Across
 * devices `to` is claimed first (created on its own, so a folder that
 * appeared meanwhile is refused, not overwritten) and `from` is copied into
 * it; `from` stays until `commit`. A failed copy removes only the folder
 * it claimed.
 * @param {string} from
 * @param {string} to
 * @param {{ move?: typeof rename }} [options] `move`: the rename, for tests.
 * @returns {Promise<{ commit: () => Promise<void>, undo: () => Promise<void> }>}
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
      throw new ChatFolderError("exists", `${to} already exists.`);
    }
    throw error;
  }
  try {
    // Into the claimed folder an entry at a time: copying the folder itself
    // onto one that exists is refused.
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
 * Moves one of this host's chat folders to `destination` (absolute, `~/...`
 * or relative to home), a folder that must not exist yet, in a folder that
 * does, outside the chat folder root wherever its links lead. Until
 * `commit` or `moveBack` the folder is reserved: nothing recreates or
 * removes the chat folder. `commit` finishes the move (across devices it
 * removes the original); `moveBack` undoes it.
 * @param {string} folder
 * @param {string} destination
 * @param {{ home?: string, owner?: string | null, move?: typeof rename }} [options]
 *   `owner`: this host's tag (getChatFolderOwner); its database's by default.
 */
export async function moveChatFolder(
  folder,
  destination,
  { home = os.homedir(), owner, move } = {},
) {
  const tag = owner ?? (await defaultOwner());
  const root = path.resolve(getChatFoldersRoot(home));
  const source = path.resolve(folder);
  if (convertingFolders.has(pathKey(source))) {
    throw new ChatFolderError("in-use", `${source} is already being moved.`);
  }
  if (!tag || !(await isOwnedChatFolder(source, tag, root))) {
    throw new ChatFolderError(
      "not-chat-folder",
      `${source} is not one of this host's chat folders.`,
    );
  }
  const target = resolveHostDirectory(destination, home);
  const parent = path.dirname(target);
  const parentStats = await stat(parent).catch(() => null);
  if (!parentStats?.isDirectory()) {
    throw new ChatFolderError("no-parent", `No folder at ${parent}.`);
  }
  // Where the new folder really lands, through any link in its parents.
  const realTarget = path.join(await realpath(parent), path.basename(target));
  const realRoot = await realpath(root).catch(() => root);
  const realSource = await realpath(source);
  if (
    [target, realTarget].some(
      (candidate) =>
        isWithin(root, candidate) ||
        isWithin(realRoot, candidate) ||
        isWithin(realSource, candidate),
    )
  ) {
    throw new ChatFolderError(
      "inside-chats",
      `Choose a folder outside ${root}.`,
    );
  }
  if (await lstat(target).catch(() => null)) {
    throw new ChatFolderError("exists", `${target} already exists.`);
  }

  const key = pathKey(source);
  convertingFolders.add(key);
  let moved;
  try {
    moved = await moveFolder(source, target, { move });
  } catch (error) {
    convertingFolders.delete(key);
    if (["EBUSY", "EPERM", "EACCES"].includes(error?.code)) {
      throw new ChatFolderError(
        "in-use",
        `Unable to move ${source} to ${target}: a file in it may be open in another program (${error.code}).`,
      );
    }
    if (["EEXIST", "ENOTEMPTY"].includes(error?.code)) {
      throw new ChatFolderError("exists", `${target} already exists.`);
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
