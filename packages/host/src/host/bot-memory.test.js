// Bot memory storage: topic normalization, line-preserving index updates,
// atomic writes, deletion, limits, and symlink containment.
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";
import {
  BOT_MEMORY_INDEX_MAX_BYTES,
  BOT_MEMORY_TOPIC_MAX_BYTES,
  deleteBotMemoryTopic,
  listBotMemory,
  normalizeMemoryTopic,
  readBotMemoryTopic,
  removeMemoryIndexEntry,
  upsertMemoryIndexEntry,
  writeBotMemoryTopic,
} from "./bot-memory.js";

let folder = null;
afterEach(async () => {
  if (folder) await rm(folder, { force: true, recursive: true });
  folder = null;
});

const makeHome = async (initialIndex = "# Memory\n") => {
  folder = await mkdtemp(path.join(tmpdir(), "dream-bot-memory-"));
  await mkdir(path.join(folder, "memory"));
  if (initialIndex !== null) {
    await writeFile(path.join(folder, "memory", "MEMORY.md"), initialIndex);
  }
  return folder;
};

test("normalizeMemoryTopic accepts clean topics, optional memory/ prefix and .md suffix, and rejects traversal", () => {
  assert.equal(normalizeMemoryTopic("preferences").topic, "preferences");
  assert.equal(normalizeMemoryTopic("preferences.md").topic, "preferences");
  assert.equal(
    normalizeMemoryTopic("memory/projects/dream.md").topic,
    "projects/dream",
  );
  assert.equal(normalizeMemoryTopic("./work-notes.MD").topic, "work-notes");

  for (const bad of [
    "",
    "MEMORY",
    "memory/MEMORY.md",
    "../AGENTS",
    "/etc/passwd",
    "a\\b",
    ".hidden",
    "a/b/c/d",
    "bad topic!",
  ]) {
    assert.throws(() => normalizeMemoryTopic(bad));
  }
});

test("upsertMemoryIndexEntry preserves hand-edited lines and updates existing topic bullets in place", () => {
  const initial = [
    "# Memory",
    "",
    "Notes kept by the user.",
    "- preferences.md: old summary",
    "- [people](people.md): Alex is the designer.",
    "",
  ].join("\n");

  const updated = upsertMemoryIndexEntry(
    initial,
    "preferences",
    "Prefers TypeScript.",
  );
  assert.equal(
    updated,
    [
      "# Memory",
      "",
      "Notes kept by the user.",
      "- [preferences](preferences.md): Prefers TypeScript.",
      "- [people](people.md): Alex is the designer.",
      "",
    ].join("\n"),
  );

  const appended = upsertMemoryIndexEntry(
    updated,
    "projects/dream",
    "Desktop agent app.",
  );
  assert.equal(
    appended,
    [
      "# Memory",
      "",
      "Notes kept by the user.",
      "- [preferences](preferences.md): Prefers TypeScript.",
      "- [people](people.md): Alex is the designer.",
      "- [projects/dream](projects/dream.md): Desktop agent app.",
      "",
    ].join("\n"),
  );

  const removed = removeMemoryIndexEntry(appended, "people");
  assert.equal(
    removed,
    [
      "# Memory",
      "",
      "Notes kept by the user.",
      "- [preferences](preferences.md): Prefers TypeScript.",
      "- [projects/dream](projects/dream.md): Desktop agent app.",
      "",
    ].join("\n"),
  );
});

test("write, list, read and delete round-trip topic files and keep MEMORY.md in sync", async () => {
  const home = await makeHome();
  const written = await writeBotMemoryTopic(home, {
    content: "# Preferences\n\n- Concise answers\n",
    summary: "Prefers concise answers.",
    topic: "preferences",
  });
  assert.deepEqual(written, {
    path: "memory/preferences.md",
    summary: "Prefers concise answers.",
    topic: "preferences",
  });

  await writeBotMemoryTopic(home, {
    content: "# Dream\n\nElectron + React app.",
    summary: "Main desktop project.",
    topic: "projects/dream",
  });

  const listed = await listBotMemory(home);
  assert.deepEqual(listed.topics, ["preferences", "projects/dream"]);
  assert.match(
    listed.index,
    /- \[preferences\]\(preferences\.md\): Prefers concise answers\./,
  );
  assert.match(
    listed.index,
    /- \[projects\/dream\]\(projects\/dream\.md\): Main desktop project\./,
  );

  const read = await readBotMemoryTopic(home, "projects/dream");
  assert.equal(read.content, "# Dream\n\nElectron + React app.\n");
  assert.equal(read.truncated, false);

  assert.deepEqual(await deleteBotMemoryTopic(home, "projects/dream"), {
    deleted: "projects/dream",
  });
  assert.deepEqual((await listBotMemory(home)).topics, ["preferences"]);
  assert.doesNotMatch(
    await readFile(path.join(home, "memory", "MEMORY.md"), "utf8"),
    /projects\/dream/,
  );
  await assert.rejects(
    () => readBotMemoryTopic(home, "projects/dream"),
    /not found/i,
  );
});

test("enforces topic size and index size caps", async () => {
  const home = await makeHome();
  await assert.rejects(
    () =>
      writeBotMemoryTopic(home, {
        content: "a".repeat(BOT_MEMORY_TOPIC_MAX_BYTES + 10),
        summary: "Too big",
        topic: "huge",
      }),
    /at most 64 KiB/,
  );

  // Fill the index nearly to 8 KiB, then confirm adding another topic is refused.
  await writeFile(
    path.join(home, "memory", "MEMORY.md"),
    `# Memory\n\n${"x".repeat(BOT_MEMORY_INDEX_MAX_BYTES - 10)}\n`,
  );
  await assert.rejects(
    () =>
      writeBotMemoryTopic(home, {
        content: "Notes",
        summary: "This pushes the index over 8 KiB",
        topic: "overflow",
      }),
    /memory index.*full/i,
  );
});

test("refuses symlinked memory directory or topic files", async (context) => {
  const outside = await mkdtemp(
    path.join(tmpdir(), "dream-bot-memory-outside-"),
  );
  try {
    await writeFile(path.join(outside, "secret.md"), "secret");
    folder = await mkdtemp(path.join(tmpdir(), "dream-bot-memory-"));
    try {
      await symlink(outside, path.join(folder, "memory"), "junction");
    } catch {
      context.skip();
      return;
    }
    await assert.rejects(
      () =>
        writeBotMemoryTopic(folder, {
          content: "hi",
          summary: "hi",
          topic: "notes",
        }),
      /regular folder|outside/,
    );
    await assert.rejects(
      () => readBotMemoryTopic(folder, "secret"),
      /regular folder|outside/,
    );
  } finally {
    await rm(outside, { force: true, recursive: true });
  }
});
