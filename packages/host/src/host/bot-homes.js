// Bot home file I/O: link-safe reads of files inside a Bot's home and
// atomic formatting/writing of its `AGENTS.md` instructions. The Bot home
// folder lifecycle itself (creation, verification, removal, sweeping) lives
// in `managed-folders.js`.
import { randomUUID } from "node:crypto";
import { open, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeProjectPathKey } from "@dream/protocol/catalog-entries.js";
import { BOT_KIND } from "@dream/protocol/project-kinds.js";
import {
  createProjectFolder,
  defaultManagedFolderOwner,
  ManagedFolderError,
  verifyBotHome,
} from "./managed-folders.js";

/** The largest `AGENTS.md` a Bot's instructions may be, in characters. */
export const BOT_INSTRUCTIONS_MAX_CHARS = 20_000;

/** The text of a Bot's `AGENTS.md`: its name as the title, then its instructions. */
export const formatBotInstructions = (name, instructions) => {
  const body = String(instructions ?? "").trim();
  return `# ${String(name ?? "").trim() || "Bot"}\n\n${body ? `${body}\n` : ""}`;
};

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

const assertInstructions = (instructions) => {
  if (String(instructions ?? "").length > BOT_INSTRUCTIONS_MAX_CHARS) {
    throw new ManagedFolderError(
      "too-long",
      `Instructions must be at most ${BOT_INSTRUCTIONS_MAX_CHARS} characters.`,
    );
  }
};

/**
 * Creates a new Bot's home with its seeded `AGENTS.md`, `CLAUDE.md`, and
 * `memory/MEMORY.md` files.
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
  findGitTopLevel,
}) {
  assertInstructions(instructions);
  return createProjectFolder({
    files: {
      "AGENTS.md": formatBotInstructions(name, instructions),
      "CLAUDE.md": "@AGENTS.md\n",
      [path.join("memory", "MEMORY.md")]: "# Memory\n",
    },
    findGitTopLevel,
    folders: ["memory", "workspace"],
    home,
    kind: BOT_KIND,
    name,
    owner,
    projectId: botId,
  });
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
  const tag = owner ?? (await defaultManagedFolderOwner());
  const verified = tag
    ? await verifyBotHome(folder, { botId, home, owner: tag })
    : null;
  if (!verified) {
    throw new ManagedFolderError(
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
