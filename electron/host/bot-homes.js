// Bot homes: the folders of Bots (GLOSSARY.md, Bot). Each Bot's Project gets
// one folder of its own under `~/.dream/bots` on its Host, created with the
// Bot. Its agent works there, keeps its memory under `memory/`, and reads
// its instructions from `AGENTS.md`.
//
// Like chat folders, a home's name ends with its state database's owner
// tag, so a host only ever removes homes it made. The root must not be
// inside a git checkout, for the same reasons.
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runGitCommand } from "../api/project-git/core.js";
import { normalizeProjectPathKey } from "../shared/persisted-state-codec.js";
import { getChatFolderOwner } from "./chat-folders.js";

/** How many characters of the Bot id name its home. */
const BOT_ID_PREFIX_LENGTH = 8;

/** The longest slug of a Bot's name in its home's name. */
const SLUG_LENGTH = 32;

/** The largest `AGENTS.md` a Bot's instructions may be, in characters. */
export const BOT_INSTRUCTIONS_MAX_CHARS = 20_000;

/** The folder that holds every bot home on this host. */
export const getBotHomesRoot = (home = os.homedir()) =>
  path.join(home, ".dream", "bots");

/** This host's owner tag, or null when no host is configured. */
const defaultOwner = async () => {
  try {
    const { resolveStateDatabasePath } = await import("../persisted-state.js");
    return getChatFolderOwner(resolveStateDatabasePath());
  } catch {
    return null;
  }
};

/** A Bot's name as the start of a folder name: `research-bot`, or `bot`. */
export const slugOfBotName = (name) =>
  String(name ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_LENGTH)
    .replace(/-+$/g, "") || "bot";

/**
 * A bot home's name: the slug of the Bot's name, the start of its id and
 * the owner tag, e.g. `research-bot-1a2b3c4d-9f8e7d6c`.
 */
export const getBotHomeName = (botId, name, owner) =>
  `${slugOfBotName(name)}-${botId.slice(0, BOT_ID_PREFIX_LENGTH)}-${owner}`;

/** Why a bot home cannot be created or changed; shown to the user. */
export class BotHomeError extends Error {
  /**
   * @param {"inside-git" | "exists" | "not-a-bot-home" | "too-long"} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "BotHomeError";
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

const nearestExistingFolder = async (folder) => {
  let current = folder;
  while (!(await exists(current))) {
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return current;
};

const defaultFindGitTopLevel = async (folder) => {
  const result = await runGitCommand(folder, ["rev-parse", "--show-toplevel"], {
    allowFailure: true,
  });
  const topLevel = result.ok ? result.stdout.trim() : "";
  return topLevel || null;
};

/** The text of a Bot's `AGENTS.md`: its name as the title, then its instructions. */
export const formatBotInstructions = (name, instructions) => {
  const body = String(instructions ?? "").trim();
  return `# ${String(name ?? "").trim() || "Bot"}\n\n${body ? `${body}\n` : ""}`;
};

/** The Bot's identity file in its home root. */
export const BOT_SOUL_FILE = "SOUL.md";

/** Starter contents of a Bot's `SOUL.md`. */
export const DEFAULT_BOT_SOUL = [
  "# Soul",
  "",
  "## Tone",
  "",
  "## Values",
  "",
  "## Boundaries",
  "",
].join("\n");

/**
 * What a new home holds. `CLAUDE.md` imports `AGENTS.md`, since Claude Code
 * reads only its own file; the Host also carries instructions, `SOUL.md` and
 * the memory index in each Bot turn's context, for Providers that load none.
 */
const seedFiles = (name, instructions) => ({
  "AGENTS.md": formatBotInstructions(name, instructions),
  "CLAUDE.md": "@AGENTS.md\n",
  [BOT_SOUL_FILE]: DEFAULT_BOT_SOUL,
  [path.join("memory", "MEMORY.md")]: "# Memory\n",
});

const assertInstructions = (instructions) => {
  if (String(instructions ?? "").length > BOT_INSTRUCTIONS_MAX_CHARS) {
    throw new BotHomeError(
      "too-long",
      `Instructions must be at most ${BOT_INSTRUCTIONS_MAX_CHARS} characters.`,
    );
  }
};

/**
 * Creates a new Bot's home with its seeded files and returns its path. The
 * leaf is created non-recursively, so a folder that already exists is never
 * handed out twice.
 * @param {{
 *   botId: string,
 *   name: string,
 *   instructions?: string,
 *   home?: string,
 *   owner?: string | null,
 *   findGitTopLevel?: (folder: string) => Promise<string | null>,
 * }} options
 */
export async function createBotHome({
  botId,
  name,
  instructions = "",
  home = os.homedir(),
  owner,
  findGitTopLevel = defaultFindGitTopLevel,
}) {
  assertInstructions(instructions);
  const tag = owner ?? (await defaultOwner());
  if (!tag) throw new Error("No host is configured to own a bot home.");
  const root = getBotHomesRoot(home);
  const existing = await nearestExistingFolder(root);
  const topLevel = existing ? await findGitTopLevel(existing) : null;
  if (topLevel) {
    throw new BotHomeError(
      "inside-git",
      `Bots are unavailable because ${root} is inside the Git repository at ${path.normalize(topLevel)}.`,
    );
  }
  await mkdir(root, { recursive: true });
  const folder = path.join(root, getBotHomeName(botId, name, tag));
  try {
    await mkdir(folder);
  } catch (error) {
    if (error?.code === "EEXIST") {
      throw new BotHomeError("exists", `${folder} already exists.`);
    }
    throw error;
  }
  try {
    await mkdir(path.join(folder, "memory"));
    await mkdir(path.join(folder, "workspace"));
    for (const [file, text] of Object.entries(seedFiles(name, instructions))) {
      await writeFile(path.join(folder, file), text, { flag: "wx" });
    }
  } catch (error) {
    await rm(folder, { force: true, recursive: true }).catch(() => {});
    throw error;
  }
  return { path: folder };
}

/** The name a home of `botId` made by `owner` has: `<slug>-<id8>-<owner>`. */
const isBotHomeName = (name, { botId, owner }) =>
  typeof name === "string" &&
  /^[a-z0-9-]+$/.test(name) &&
  name.endsWith(
    botId ? `-${botId.slice(0, BOT_ID_PREFIX_LENGTH)}-${owner}` : `-${owner}`,
  );

/**
 * Whether `folder` reads as a home this host made for `botId` (any Bot's
 * when omitted): directly under the root and named with the Bot's id and
 * this host's owner tag. A check of the path's text only; anything that
 * writes or removes there resolves it first (verifyBotHome).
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

/**
 * The real path of a home this host made for `botId`, or null when
 * `folder` is not one: the real root's own child, a directory rather than
 * a link, named for the Bot and the owner. Symlinks and junctions in the
 * folder itself, or anything that resolves outside the root, are refused.
 * @param {string} folder
 * @param {{ home?: string, owner: string, botId?: string }} options
 */
export const verifyBotHome = async (
  folder,
  { home = os.homedir(), owner, botId },
) => {
  if (!isOwnBotHome(folder, { botId, home, owner })) return null;
  try {
    const entry = await lstat(folder);
    if (!entry.isDirectory() || entry.isSymbolicLink()) return null;
    const realRoot = await realpath(getBotHomesRoot(home));
    const realFolder = await realpath(folder);
    const relative = path.relative(realRoot, realFolder);
    if (
      !relative ||
      relative !== path.basename(relative) ||
      relative === ".." ||
      !isBotHomeName(relative.toLowerCase(), { botId, owner })
    ) {
      return null;
    }
    return realFolder;
  } catch {
    return null;
  }
};

/**
 * Removes a Bot's home and everything in it (its memory included). Only a
 * home this host made for that Bot is removed; anything else is refused.
 * True when a folder was removed, false when there was none.
 * @param {string} folder
 * @param {{ botId: string, home?: string, owner?: string | null }} options
 */
export async function removeBotHome(
  folder,
  { botId, home = os.homedir(), owner },
) {
  const tag = owner ?? (await defaultOwner());
  if (!(await exists(folder))) return false;
  const verified = tag
    ? await verifyBotHome(folder, { botId, home, owner: tag })
    : null;
  if (!verified) {
    throw new BotHomeError(
      "not-a-bot-home",
      `${folder} is not a bot home this host made.`,
    );
  }
  await rm(verified, { force: true, recursive: true });
  return true;
}

/**
 * A file of a Bot home, when it is a regular file reached without a link on
 * the way: a link, or a junction standing in for a folder, could point
 * outside the home. Its first `maxBytes`, cut at the start of a character,
 * and whether there was more; empty when it is missing or reached through
 * a link. The path is checked again once the file is open, so one swapped
 * in between is not read.
 * @param {string} folder
 * @param {string} relative
 * @param {{ maxBytes?: number }} [options]
 * @returns {Promise<{ text: string, truncated: boolean }>}
 */
export async function readBotHomeFile(
  folder,
  relative,
  { maxBytes = 1024 * 1024 } = {},
) {
  const empty = { text: "", truncated: false };
  const missing = (error) => {
    if (["ENOENT", "ENOTDIR", "EISDIR"].includes(error?.code)) return empty;
    throw error;
  };
  let expected;
  try {
    expected = path.join(await realpath(folder), relative);
  } catch (error) {
    return missing(error);
  }
  // The same file, by path and identity, without a link to reach it.
  const unlinked = async (info) => {
    const real = await realpath(expected);
    const now = await stat(expected, { bigint: true });
    return (
      normalizeProjectPathKey(real) === normalizeProjectPathKey(expected) &&
      now.isFile() &&
      (!info || (now.ino === info.ino && now.dev === info.dev))
    );
  };
  let handle;
  try {
    if (!(await unlinked(null))) return empty;
    handle = await open(expected, "r");
  } catch (error) {
    return missing(error);
  }
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || !(await unlinked(info).catch(() => false))) {
      return empty;
    }
    const buffer = Buffer.alloc(Math.min(Number(info.size), maxBytes) + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        filled,
        buffer.length - filled,
        filled,
      );
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    if (filled <= maxBytes) {
      return {
        text: buffer.subarray(0, filled).toString("utf8"),
        truncated: false,
      };
    }
    let end = maxBytes;
    while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
    return { text: buffer.subarray(0, end).toString("utf8"), truncated: true };
  } finally {
    await handle.close();
  }
}

/** A Bot's instructions: its `AGENTS.md`, or "" when there is none or it is a link. */
export const readBotInstructions = async (folder) =>
  (await readBotHomeFile(folder, "AGENTS.md")).text;

/**
 * Seeds `SOUL.md` in an existing bot home owned by this host when missing.
 * Uses exclusive creation (`wx`), so an existing file is never overwritten.
 * @param {string} folder
 * @param {{ botId: string, home?: string, owner?: string | null }} options
 */
export async function ensureBotSoulFile(
  folder,
  { botId, home = os.homedir(), owner },
) {
  const tag = owner ?? (await defaultOwner());
  const verified = tag
    ? await verifyBotHome(folder, { botId, home, owner: tag })
    : null;
  if (!verified) return false;
  try {
    await writeFile(path.join(verified, BOT_SOUL_FILE), DEFAULT_BOT_SOUL, {
      flag: "wx",
    });
    return true;
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
}

/**
 * Replaces a Bot's `AGENTS.md` with its name and `instructions`, in the
 * home this host made for it. The new file is written beside it and
 * renamed over it, so a reader never sees half a file and a link there is
 * replaced rather than followed.
 * @param {string} folder
 * @param {string} name
 * @param {string} instructions
 * @param {{ botId: string, home?: string, owner?: string | null }} options
 */
export async function writeBotInstructions(
  folder,
  name,
  instructions,
  { botId, home = os.homedir(), owner },
) {
  assertInstructions(instructions);
  const tag = owner ?? (await defaultOwner());
  const verified = tag
    ? await verifyBotHome(folder, { botId, home, owner: tag })
    : null;
  if (!verified) {
    throw new BotHomeError(
      "not-a-bot-home",
      `${folder} is not a bot home this host made.`,
    );
  }
  const target = path.join(verified, "AGENTS.md");
  const temporary = path.join(verified, `.AGENTS.md.${randomUUID()}.tmp`);
  await writeFile(temporary, formatBotInstructions(name, instructions), {
    flag: "wx",
  });
  try {
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

/** A home this young may not have reached the catalog yet. */
export const BOT_HOME_SWEEP_GRACE_MS = 60 * 60 * 1000;

/**
 * Removes this host's bot homes no Project owns any more: what a removal
 * could not delete (a file held open on Windows) or a creation that never
 * reached the catalog. Only real folders directly under the root named with
 * this host's owner tag are considered, and none younger than the grace
 * period.
 * @param {{ listProjectPaths: () => Promise<string[]> }} catalog
 * @param {{ home?: string, now?: number, graceMs?: number, owner?: string | null }} [options]
 * @returns {Promise<string[]>} the folders removed
 */
export async function sweepBotHomes(
  catalog,
  {
    home = os.homedir(),
    now = Date.now(),
    graceMs = BOT_HOME_SWEEP_GRACE_MS,
    owner,
  } = {},
) {
  const removed = [];
  try {
    const tag = owner ?? (await defaultOwner());
    if (!tag) return removed;
    const root = getBotHomesRoot(home);
    const entries = await readdir(root, { withFileTypes: true }).catch(
      (error) => {
        if (error?.code === "ENOENT") return [];
        throw error;
      },
    );
    const candidates = entries.filter(
      (entry) =>
        entry.isDirectory() &&
        /^[a-z0-9-]+-[0-9a-f]{8}-/.test(entry.name) &&
        isBotHomeName(entry.name, { owner: tag }),
    );
    if (candidates.length === 0) return removed;
    const owned = new Set(
      (await catalog.listProjectPaths()).map((projectPath) =>
        normalizeProjectPathKey(
          typeof projectPath === "string" ? projectPath : "",
        ),
      ),
    );
    for (const entry of candidates) {
      const folder = path.join(root, entry.name);
      if (owned.has(normalizeProjectPathKey(folder))) continue;
      const stats = await lstat(folder);
      if (!stats.isDirectory() || now - stats.mtimeMs < graceMs) continue;
      const verified = await verifyBotHome(folder, { home, owner: tag });
      if (!verified) continue;
      await rm(verified, { force: true, recursive: true });
      removed.push(folder);
    }
  } catch (error) {
    console.warn("Unable to clean up bot homes.", error);
  }
  return removed;
}

/**
 * The instructions part of an `AGENTS.md` written by
 * formatBotInstructions: the text after its title line. A file the user
 * edited by hand is returned whole when it does not start with a title.
 */
export const instructionsFromAgentsFile = (text) => {
  const value = String(text ?? "");
  const match = /^# [^\n]*\n(?:\n)?/.exec(value);
  return (match ? value.slice(match[0].length) : value).trim();
};
