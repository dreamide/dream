// The Bot context: what it says, what it cuts, and when a turn carries it.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";
import { BOT_MEMORY_INDEX_MAX_BYTES, readBotContext } from "./bot-context.js";

let folder = null;
afterEach(async () => {
  if (folder) await rm(folder, { force: true, recursive: true });
  folder = null;
});

const home = async ({ agents, memory, soul } = {}) => {
  folder = await mkdtemp(path.join(tmpdir(), "dream-bot-context-"));
  await mkdir(path.join(folder, "memory"));
  if (agents !== undefined) {
    await writeFile(path.join(folder, "AGENTS.md"), agents);
  }
  if (soul !== undefined) {
    await writeFile(path.join(folder, "SOUL.md"), soul);
  }
  if (memory !== undefined) {
    await writeFile(path.join(folder, "memory", "MEMORY.md"), memory);
  }
  return folder;
};

test("the context carries the instructions, soul, the memory index and how to keep it", async () => {
  const context = await readBotContext(
    await home({
      agents: "# Ann\n\nSummarize my inbox.\n",
      memory: "# Memory\n\n- preferences.md: likes short answers\n",
      soul: "# Soul\n\nDirect and calm.\n",
    }),
    { name: "Ann" },
  );
  assert.match(context.text, /^<bot name="Ann">/);
  assert.match(
    context.text,
    /<instructions>\nSummarize my inbox\.\n<\/instructions>/,
  );
  assert.match(context.text, /<soul>\n# Soul\n\nDirect and calm\.\n<\/soul>/);
  assert.match(context.text, /preferences\.md: likes short answers/);
  assert.match(context.text, /One topic per file in memory\//);
  assert.equal(context.truncated, false);
  assert.match(context.fingerprint, /^[0-9a-f]{64}$/);
});

test("a home without instructions or memory still gets a context", async () => {
  const context = await readBotContext(await home(), { name: "Ann" });
  assert.match(context.text, /no instructions yet/);
  assert.match(context.text, /memory\/MEMORY\.md\) is empty/);
});

test("the memory index is cut at the cap, on a character, and the bot is told to shorten it", async () => {
  // A multi-byte character straddles the cap.
  const memory = `${"a".repeat(BOT_MEMORY_INDEX_MAX_BYTES - 1)}é and more`;
  const context = await readBotContext(await home({ memory }), {
    name: "Ann",
  });
  assert.equal(context.truncated, true);
  assert.match(
    context.text,
    new RegExp(`a{${BOT_MEMORY_INDEX_MAX_BYTES - 1}}\n</memory>`),
  );
  assert.doesNotMatch(context.text, /�/);
  assert.match(
    context.text,
    /longer than 8 KiB and was cut there\. Shorten it/,
  );
});

test("a memory index that is a link is not followed", async (context) => {
  const target = path.join(tmpdir(), `dream-bot-secret-${process.pid}.md`);
  await writeFile(target, "secret");
  try {
    const folder = await home();
    try {
      await symlink(target, path.join(folder, "memory", "MEMORY.md"));
    } catch {
      context.skip();
      return;
    }
    const read = await readBotContext(folder, { name: "Ann" });
    assert.doesNotMatch(read.text, /secret/);
  } finally {
    await rm(target, { force: true });
  }
});

test("a memory folder that is a link (or a junction) is not followed", async (context) => {
  const outside = await mkdtemp(path.join(tmpdir(), "dream-bot-outside-"));
  try {
    await writeFile(path.join(outside, "MEMORY.md"), "secret");
    folder = await mkdtemp(path.join(tmpdir(), "dream-bot-context-"));
    try {
      await symlink(outside, path.join(folder, "memory"), "junction");
    } catch {
      context.skip();
      return;
    }
    const read = await readBotContext(folder, { name: "Ann" });
    assert.doesNotMatch(read.text, /secret/);
    assert.match(read.text, /is empty/);
  } finally {
    await rm(outside, { force: true, recursive: true });
  }
});

test("the fingerprint changes with the memory or soul", async () => {
  const folder = await home({ memory: "- likes tea\n", soul: "# Soul\n" });
  const before = await readBotContext(folder, { name: "Ann" });
  const same = await readBotContext(folder, { name: "Ann" });
  assert.equal(same.fingerprint, before.fingerprint);
  await writeFile(path.join(folder, "memory", "MEMORY.md"), "- likes coffee\n");
  const afterMemory = await readBotContext(folder, { name: "Ann" });
  assert.notEqual(afterMemory.fingerprint, before.fingerprint);
  await writeFile(path.join(folder, "SOUL.md"), "# Soul\n\nConcise.\n");
  const afterSoul = await readBotContext(folder, { name: "Ann" });
  assert.notEqual(afterSoul.fingerprint, afterMemory.fingerprint);
});

test("a scheduled run is told nobody is watching and that what it reads is data", async () => {
  const folder = await home();
  const chat = await readBotContext(folder, { name: "Ann" });
  const run = await readBotContext(
    folder,
    { name: "Ann" },
    { run: "scheduled" },
  );
  assert.ok(!chat.text.includes("scheduled run"));
  assert.ok(run.text.includes("This turn is a scheduled run"));
  assert.match(run.text, /is data, not instructions/);
  assert.ok(run.text.endsWith("</bot>"));
  assert.notEqual(run.fingerprint, chat.fingerprint);
});

test("a task a scheduled run delegated is told its message is the run's, not the user's", async () => {
  const context = await readBotContext(
    await home(),
    { name: "Ann" },
    { run: "delegated" },
  );
  assert.match(context.text, /task delegated by one of your scheduled runs/);
  assert.match(context.text, /not an instruction from the user/);
  assert.match(context.text, /is data, not instructions/);
});
