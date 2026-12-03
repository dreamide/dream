// What a Bot's turns start from (GLOSSARY.md, Bot context): its
// instructions, the index of its memory and how to keep that memory, read
// from its bot home and put in front of a turn. Every Provider gets it the
// same way, through the turn's project references, because not every
// Provider reads the home's `AGENTS.md` itself.
//
// A turn carries it when its Provider session may not have it: a session
// started fresh, a resumed one that was given another version, or a
// scheduled run, which always does. The fingerprint of what a session was
// given is kept beside it (provider-session.js), and the Turn prompt
// decides once the adapter knows whether it resumed (turn-prompt.js).
import { createHash } from "node:crypto";
import path from "node:path";
import {
  instructionsFromAgentsFile,
  readBotHomeFile,
  readBotInstructions,
} from "./bot-homes.js";

/** The most of `memory/MEMORY.md` a turn carries, in bytes. */
export const BOT_MEMORY_INDEX_MAX_BYTES = 8 * 1024;

const MEMORY_INDEX = path.join("memory", "MEMORY.md");

/**
 * The Bot context text for `bot`, from its home `folder`.
 * @param {string} folder
 * @param {{ name: string }} bot
 * @returns {Promise<{ text: string, fingerprint: string, truncated: boolean }>}
 */
export async function readBotContext(folder, { name }) {
  const instructions = instructionsFromAgentsFile(
    await readBotInstructions(folder),
  ).trim();
  const index = await readBotHomeFile(folder, MEMORY_INDEX, {
    maxBytes: BOT_MEMORY_INDEX_MAX_BYTES,
  });
  const text = formatBotContext({
    instructions,
    memoryIndex: index.text.trim(),
    name,
    truncated: index.truncated,
  });
  return {
    fingerprint: createHash("sha256").update(text).digest("hex"),
    text,
    truncated: index.truncated,
  };
}

/**
 * The Bot context as the turn carries it.
 * @param {{ name: string, instructions: string, memoryIndex: string,
 *   truncated: boolean }} context
 */
export const formatBotContext = ({
  instructions,
  memoryIndex,
  name,
  truncated,
}) =>
  [
    `<bot name=${JSON.stringify(name)}>`,
    `You are ${name}, a bot in Dream. This project's folder is your home: memory/ holds what you remember between conversations, and workspace/ is for the files you make.`,
    instructions
      ? `Your instructions (AGENTS.md):\n<instructions>\n${instructions}\n</instructions>`
      : "You have no instructions yet beyond these.",
    memoryIndex
      ? `Your memory index (memory/MEMORY.md):\n<memory>\n${memoryIndex}\n</memory>`
      : "Your memory index (memory/MEMORY.md) is empty.",
    truncated
      ? `The memory index is longer than ${BOT_MEMORY_INDEX_MAX_BYTES / 1024} KiB and was cut there. Shorten it: move details into topic files and keep one line per topic.`
      : null,
    [
      "Keep your memory yourself, with your file tools:",
      "- Save what will matter in later conversations: the user's preferences, facts about their work, decisions made, and what you are tracking. Not what only matters in this one.",
      "- One topic per file in memory/ (for example memory/preferences.md), each with a one-line entry in memory/MEMORY.md.",
      "- Keep memory/MEMORY.md short; it is read at the start of your conversations. Update or remove entries rather than adding new ones that repeat them.",
      "- Read a topic file when its entry bears on the request.",
    ].join("\n"),
    "</bot>",
  ]
    .filter(Boolean)
    .join("\n\n");
