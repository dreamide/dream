// Bot memory storage (GLOSSARY.md, Bot): reading, listing, writing and
// deleting topic files under a Bot home's `memory/`, while keeping the
// index (`memory/MEMORY.md`) in sync as one line per topic.
//
// Writes stay strictly inside the real `memory/` directory without following
// symlinks or junctions, replace files atomically via a sibling temp file,
// and preserve any hand-edited lines in `memory/MEMORY.md`.
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { normalizeProjectPathKey } from "../shared/persisted-state-codec.js";
import { readBotHomeFile } from "./bot-homes.js";

/** The memory directory inside a Bot home. */
export const BOT_MEMORY_DIR = "memory";

/** The relative path of the memory index inside a Bot home. */
export const BOT_MEMORY_INDEX_FILE = path.join(BOT_MEMORY_DIR, "MEMORY.md");

/** The most of `memory/MEMORY.md` a turn carries, in bytes. */
export const BOT_MEMORY_INDEX_MAX_BYTES = 8 * 1024;

/** The largest topic file a Bot may write or read through its memory tools. */
export const BOT_MEMORY_TOPIC_MAX_BYTES = 64 * 1024;

/** The longest one-line summary for an index entry, in characters. */
export const BOT_MEMORY_SUMMARY_MAX_CHARS = 200;

/** The most topic files a Bot may keep under `memory/`. */
export const BOT_MEMORY_TOPICS_MAX = 200;

/** Maximum nesting depth of a topic path (e.g. `a/b/c`). */
const TOPIC_MAX_DEPTH = 3;

/** Maximum length of a normalized topic name. */
const TOPIC_MAX_LENGTH = 100;

const TOPIC_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

/** Why a memory operation was refused; its message is shown to the agent. */
export class BotMemoryError extends Error {
  /**
   * @param {"invalid-topic" | "reserved-topic" | "not-found" | "too-large"
   *   | "index-full" | "topics-limit" | "invalid-summary" | "unsafe-path"} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "BotMemoryError";
    this.code = code;
  }
}

/**
 * Normalizes a topic name (accepting optional leading `memory/` or `./` and
 * trailing `.md`) and validates that it is a safe relative path under `memory/`.
 * @param {string} raw
 * @returns {{ topic: string, relativePath: string }}
 */
export function normalizeMemoryTopic(raw) {
  let value = String(raw ?? "").trim();
  if (!value) {
    throw new BotMemoryError(
      "invalid-topic",
      'Topic name is required, for example "preferences" or "projects/dream".',
    );
  }
  if (value.includes("\\") || value.startsWith("/")) {
    throw new BotMemoryError(
      "invalid-topic",
      'Use forward slashes for topic names without a leading slash, for example "projects/dream".',
    );
  }
  value = value.replace(/^(?:\.\/)+/, "");
  if (value.toLowerCase().startsWith("memory/")) {
    value = value.slice("memory/".length);
  }
  value = value.replace(/\.md$/i, "");

  if (value.toLowerCase() === "memory") {
    throw new BotMemoryError(
      "reserved-topic",
      'MEMORY.md is the index maintained automatically. Use a topic name such as "preferences".',
    );
  }
  if (!value || value.length > TOPIC_MAX_LENGTH) {
    throw new BotMemoryError(
      "invalid-topic",
      `Topic name must be 1 to ${TOPIC_MAX_LENGTH} characters.`,
    );
  }
  const segments = value.split("/");
  if (segments.length > TOPIC_MAX_DEPTH) {
    throw new BotMemoryError(
      "invalid-topic",
      `Topic path may be at most ${TOPIC_MAX_DEPTH} levels deep.`,
    );
  }
  for (const segment of segments) {
    if (!TOPIC_SEGMENT_RE.test(segment)) {
      throw new BotMemoryError(
        "invalid-topic",
        `Invalid topic segment "${segment}". Use letters, digits, hyphens, underscores, and "/" for subfolders.`,
      );
    }
  }
  const topic = segments.join("/");
  return {
    relativePath: `${path.join(BOT_MEMORY_DIR, ...segments)}.md`,
    topic,
  };
}

/**
 * Normalizes a one-line summary for `memory/MEMORY.md`.
 * @param {string} raw
 */
export function normalizeMemorySummary(raw) {
  const singleLine = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!singleLine) {
    throw new BotMemoryError(
      "invalid-summary",
      "A short one-line summary is required so the memory index says what this topic holds.",
    );
  }
  if (singleLine.length > BOT_MEMORY_SUMMARY_MAX_CHARS) {
    throw new BotMemoryError(
      "invalid-summary",
      `Summary must be at most ${BOT_MEMORY_SUMMARY_MAX_CHARS} characters.`,
    );
  }
  return singleLine;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a Markdown bullet line in `memory/MEMORY.md` indexes `topic`.
 * Recognizes `- [label](topic.md)...`, `- [label](./topic.md)...`,
 * `- [label](memory/topic.md)...`, `- topic.md: ...`, and `- topic: ...`.
 */
const isTopicIndexLine = (line, topic) => {
  const escaped = escapeRegExp(topic);
  const linkPattern = new RegExp(
    `^\\s*[-*]\\s+\\[[^\\]]*\\]\\((?:\\.\\/|memory\\/)?${escaped}\\.md(?:#[^)]*)?\\)(?:\\s*[:\\u2014-]|\\s*$)`,
    "i",
  );
  if (linkPattern.test(line)) return true;
  const plainPattern = new RegExp(
    `^\\s*[-*]\\s+\`?(?:\\.\\/|memory\\/)?${escaped}(?:\\.md)?\`?\\s*[:\\u2014-]`,
    "i",
  );
  return plainPattern.test(line);
};

/**
 * Returns the next `memory/MEMORY.md` text with `topic`'s bullet updated or
 * appended, preserving all other lines.
 * @param {string} current
 * @param {string} topic
 * @param {string} summary
 */
export function upsertMemoryIndexEntry(current, topic, summary) {
  const bullet = `- [${topic}](${topic}.md): ${summary}`;
  const normalized = String(current ?? "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) {
    return `# Memory\n\n${bullet}\n`;
  }
  const lines = normalized.replace(/\n+$/, "").split("\n");
  let replaced = false;
  const next = [];
  for (const line of lines) {
    if (isTopicIndexLine(line, topic)) {
      if (!replaced) {
        next.push(bullet);
        replaced = true;
      }
    } else {
      next.push(line);
    }
  }
  if (!replaced) {
    // Separate a single `# Memory` header from its first bullet with a blank line.
    if (next.length === 1 && /^#\s/.test(next[0])) {
      next.push("");
    }
    next.push(bullet);
  }
  return `${next.join("\n")}\n`;
}

/**
 * Returns the next `memory/MEMORY.md` text with any bullet referencing `topic`
 * removed, preserving all other lines.
 * @param {string} current
 * @param {string} topic
 */
export function removeMemoryIndexEntry(current, topic) {
  const normalized = String(current ?? "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) return "# Memory\n";
  const lines = normalized.replace(/\n+$/, "").split("\n");
  const kept = lines.filter((line) => !isTopicIndexLine(line, topic));
  while (kept.length > 1 && kept.at(-1) === "") kept.pop();
  return kept.length > 0 ? `${kept.join("\n")}\n` : "# Memory\n";
}

/**
 * Resolves `<folder>/memory` when it is a real directory inside `folder`
 * without a symlink or junction on the way. Creates it when `create` is true.
 * @param {string} folder
 * @param {{ create?: boolean }} [options]
 * @returns {Promise<string | null>}
 */
async function resolveRealMemoryDir(folder, { create = false } = {}) {
  let realHome;
  try {
    realHome = await realpath(folder);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error?.code)) return null;
    throw error;
  }
  const expected = path.join(realHome, BOT_MEMORY_DIR);
  let info;
  try {
    info = await lstat(expected);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    if (!create) return null;
    await mkdir(expected);
    info = await lstat(expected);
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new BotMemoryError(
      "unsafe-path",
      "The bot's memory directory is not a regular folder.",
    );
  }
  const realDir = await realpath(expected);
  if (normalizeProjectPathKey(realDir) !== normalizeProjectPathKey(expected)) {
    throw new BotMemoryError(
      "unsafe-path",
      "The bot's memory directory resolves outside its home.",
    );
  }
  return realDir;
}

/**
 * Ensures every parent directory of `segments` under `realMemoryDir` exists
 * as a real directory (no symlinks).
 * @param {string} realMemoryDir
 * @param {string[]} dirSegments
 */
async function ensureRealSubdirs(realMemoryDir, dirSegments) {
  let current = realMemoryDir;
  for (const segment of dirSegments) {
    const next = path.join(current, segment);
    let info;
    try {
      info = await lstat(next);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      await mkdir(next);
      info = await lstat(next);
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new BotMemoryError(
        "unsafe-path",
        `Cannot write memory inside "${segment}": it is not a regular folder.`,
      );
    }
    const realNext = await realpath(next);
    if (normalizeProjectPathKey(realNext) !== normalizeProjectPathKey(next)) {
      throw new BotMemoryError(
        "unsafe-path",
        `Cannot write memory inside "${segment}": path resolves outside memory/.`,
      );
    }
    current = realNext;
  }
  return current;
}

/** Atomically replaces `target` inside a verified directory, refusing symlinks. */
async function writeFileAtomically(target, text) {
  try {
    const existing = await lstat(target);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new BotMemoryError(
        "unsafe-path",
        "Refusing to overwrite a non-regular memory file.",
      );
    }
  } catch (error) {
    if (error instanceof BotMemoryError) throw error;
    if (error?.code !== "ENOENT") throw error;
  }
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomUUID()}.tmp`,
  );
  await writeFile(temporary, text, { flag: "wx" });
  try {
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

/** Lists topic names (POSIX-style, without `.md`) under `realMemoryDir`. */
async function listTopicsInDir(realMemoryDir, prefix = "") {
  const dir = prefix
    ? path.join(realMemoryDir, ...prefix.split("/"))
    : realMemoryDir;
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (["ENOENT", "ENOTDIR"].includes(error?.code)) return [];
    throw error;
  });
  const topics = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      topics.push(...(await listTopicsInDir(realMemoryDir, rel)));
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      const topic = rel.replace(/\.md$/i, "");
      if (topic.toLowerCase() !== "memory") {
        topics.push(topic);
      }
    }
  }
  return topics.sort((a, b) => a.localeCompare(b));
}

/**
 * Lists the memory index and existing topic names for a Bot home.
 * @param {string} folder
 */
export async function listBotMemory(folder) {
  const index = await readBotHomeFile(folder, BOT_MEMORY_INDEX_FILE, {
    maxBytes: BOT_MEMORY_INDEX_MAX_BYTES,
  });
  let realDir = null;
  try {
    realDir = await resolveRealMemoryDir(folder);
  } catch (error) {
    if (!(error instanceof BotMemoryError)) throw error;
  }
  const topics = realDir ? await listTopicsInDir(realDir) : [];
  return {
    index: index.text.trim(),
    indexTruncated: index.truncated,
    topics,
  };
}

/**
 * Reads a single memory topic file from a Bot home.
 * @param {string} folder
 * @param {string} rawTopic
 */
export async function readBotMemoryTopic(folder, rawTopic) {
  const { relativePath, topic } = normalizeMemoryTopic(rawTopic);
  const realDir = await resolveRealMemoryDir(folder);
  if (!realDir) {
    throw new BotMemoryError("not-found", `Memory topic "${topic}" not found.`);
  }
  const target = `${path.join(realDir, ...topic.split("/"))}.md`;
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new BotMemoryError(
        "not-found",
        `Memory topic "${topic}" not found.`,
      );
    }
  } catch (error) {
    if (error instanceof BotMemoryError) throw error;
    if (["ENOENT", "ENOTDIR"].includes(error?.code)) {
      throw new BotMemoryError(
        "not-found",
        `Memory topic "${topic}" not found.`,
      );
    }
    throw error;
  }
  const read = await readBotHomeFile(folder, relativePath, {
    maxBytes: BOT_MEMORY_TOPIC_MAX_BYTES,
  });
  return {
    content: read.text,
    path: `${BOT_MEMORY_DIR}/${topic}.md`,
    topic,
    truncated: read.truncated,
  };
}

/**
 * Writes a memory topic file and updates its one-line entry in `memory/MEMORY.md`.
 * @param {string} folder
 * @param {{ topic: string, summary: string, content: string }} input
 */
export async function writeBotMemoryTopic(
  folder,
  { topic: rawTopic, summary: rawSummary, content },
) {
  const { topic } = normalizeMemoryTopic(rawTopic);
  const summary = normalizeMemorySummary(rawSummary);
  const rawContent = String(content ?? "");
  const normalizedContent = rawContent.endsWith("\n")
    ? rawContent
    : `${rawContent}\n`;
  if (
    Buffer.byteLength(normalizedContent, "utf8") > BOT_MEMORY_TOPIC_MAX_BYTES
  ) {
    throw new BotMemoryError(
      "too-large",
      `Topic content must be at most ${BOT_MEMORY_TOPIC_MAX_BYTES / 1024} KiB.`,
    );
  }
  const realDir = await resolveRealMemoryDir(folder, { create: true });
  if (!realDir) {
    throw new BotMemoryError(
      "unsafe-path",
      "The bot's home folder is missing.",
    );
  }

  const existingTopics = await listTopicsInDir(realDir);
  const isNewTopic = !existingTopics.some(
    (item) => item.toLowerCase() === topic.toLowerCase(),
  );
  if (isNewTopic && existingTopics.length >= BOT_MEMORY_TOPICS_MAX) {
    throw new BotMemoryError(
      "topics-limit",
      `You already have ${BOT_MEMORY_TOPICS_MAX} memory topics, the most allowed. Update or delete an old topic first.`,
    );
  }

  const currentIndex = (
    await readBotHomeFile(folder, BOT_MEMORY_INDEX_FILE, {
      maxBytes: 1024 * 1024,
    })
  ).text;
  const nextIndex = upsertMemoryIndexEntry(currentIndex, topic, summary);
  const currentBytes = Buffer.byteLength(currentIndex, "utf8");
  const nextBytes = Buffer.byteLength(nextIndex, "utf8");
  if (nextBytes > BOT_MEMORY_INDEX_MAX_BYTES && nextBytes > currentBytes) {
    throw new BotMemoryError(
      "index-full",
      `Your memory index (memory/MEMORY.md) is full (${BOT_MEMORY_INDEX_MAX_BYTES / 1024} KiB). Delete or shorten old topics first.`,
    );
  }

  const segments = topic.split("/");
  const parentDir = await ensureRealSubdirs(realDir, segments.slice(0, -1));
  const topicFile = path.join(parentDir, `${segments.at(-1)}.md`);
  await writeFileAtomically(topicFile, normalizedContent);
  await writeFileAtomically(path.join(realDir, "MEMORY.md"), nextIndex);

  return {
    path: `${BOT_MEMORY_DIR}/${topic}.md`,
    summary,
    topic,
  };
}

/**
 * Deletes a memory topic file and removes its entry from `memory/MEMORY.md`.
 * @param {string} folder
 * @param {string} rawTopic
 */
export async function deleteBotMemoryTopic(folder, rawTopic) {
  const { topic } = normalizeMemoryTopic(rawTopic);
  const realDir = await resolveRealMemoryDir(folder);
  if (!realDir) {
    throw new BotMemoryError("not-found", `Memory topic "${topic}" not found.`);
  }
  const segments = topic.split("/");
  const topicFile = `${path.join(realDir, ...segments)}.md`;
  let info;
  try {
    info = await lstat(topicFile);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error?.code)) {
      throw new BotMemoryError(
        "not-found",
        `Memory topic "${topic}" not found.`,
      );
    }
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new BotMemoryError(
      "unsafe-path",
      "Refusing to delete a non-regular memory file.",
    );
  }
  const realTarget = await realpath(topicFile);
  if (
    normalizeProjectPathKey(realTarget) !== normalizeProjectPathKey(topicFile)
  ) {
    throw new BotMemoryError(
      "unsafe-path",
      "Refusing to delete a file outside memory/.",
    );
  }
  await unlink(realTarget);

  // Clean up empty nested subdirectories inside memory/, never memory/ itself.
  let parent = path.dirname(realTarget);
  while (normalizeProjectPathKey(parent) !== normalizeProjectPathKey(realDir)) {
    const remaining = await readdir(parent).catch(() => ["keep"]);
    if (remaining.length > 0) break;
    await rm(parent, { recursive: false }).catch(() => {});
    parent = path.dirname(parent);
  }

  const currentIndex = (
    await readBotHomeFile(folder, BOT_MEMORY_INDEX_FILE, {
      maxBytes: 1024 * 1024,
    })
  ).text;
  const nextIndex = removeMemoryIndexEntry(currentIndex, topic);
  await writeFileAtomically(path.join(realDir, "MEMORY.md"), nextIndex);

  return { deleted: topic };
}
