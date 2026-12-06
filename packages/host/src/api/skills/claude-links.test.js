import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "vitest";
import { configureHostDataDirectory } from "../../host/host-paths.js";
import {
  getClaudeSkillLinkStatus,
  setClaudeSkillLinksEnabled,
  syncClaudeSkillLinks,
} from "./claude-links.js";

let tempRoot;
let agentsRoot;
let claudeRoot;
const previousEnv = {};

const writeSkill = async (root, name) => {
  const directory = path.join(root, name);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    path.join(directory, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${name}\n---\nBody`,
  );
  return directory;
};

const isLinkTo = async (entryPath, target) => {
  const stat = await fs.lstat(entryPath);
  if (!stat.isSymbolicLink()) {
    return false;
  }
  return (await fs.realpath(entryPath)) === (await fs.realpath(target));
};

const exists = async (entryPath) => {
  try {
    await fs.lstat(entryPath);
    return true;
  } catch {
    return false;
  }
};

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dream-skill-links-"));
  const home = path.join(tempRoot, "home");
  agentsRoot = path.join(home, ".agents", "skills");
  claudeRoot = path.join(home, ".claude", "skills");
  await fs.mkdir(agentsRoot, { recursive: true });
  for (const key of ["DREAM_SKILLS_HOME", "CLAUDE_CONFIG_DIR"]) {
    previousEnv[key] = process.env[key];
  }
  process.env.DREAM_SKILLS_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = "";
  configureHostDataDirectory(path.join(tempRoot, "data"));
});

afterEach(async () => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  await fs.rm(tempRoot, { force: true, recursive: true });
});

test("linking is off by default and writes nothing", async () => {
  await writeSkill(agentsRoot, "astro");

  const status = await getClaudeSkillLinkStatus();
  assert.equal(status.enabled, false);
  assert.deepEqual(status.pending, ["astro"]);
  assert.equal(await syncClaudeSkillLinks(), null);
  assert.equal(await exists(claudeRoot), false);
});

test("turning linking on links every skill Claude does not already have", async () => {
  const astro = await writeSkill(agentsRoot, "astro");
  const own = await writeSkill(agentsRoot, "own-link");
  await writeSkill(agentsRoot, "taken");
  await fs.mkdir(path.join(agentsRoot, "not-a-skill"), { recursive: true });
  // Claude's own skill with the same name, and a link the user made.
  await writeSkill(claudeRoot, "taken");
  await fs.symlink(own, path.join(claudeRoot, "own-link"), "junction");

  const status = await setClaudeSkillLinksEnabled(true);

  assert.equal(status.enabled, true);
  assert.deepEqual(status.linked, ["astro"]);
  assert.deepEqual(status.alreadyAvailable, ["own-link"]);
  assert.deepEqual(
    status.conflicts.map((item) => item.name),
    ["taken"],
  );
  assert.equal(await isLinkTo(path.join(claudeRoot, "astro"), astro), true);
  // The conflicting folder is untouched.
  assert.equal(
    (await fs.lstat(path.join(claudeRoot, "taken"))).isSymbolicLink(),
    false,
  );
});

test("sync links new skills and removes only its own links to deleted skills", async () => {
  await writeSkill(agentsRoot, "astro");
  const gone = await writeSkill(agentsRoot, "gone");
  const userGone = await writeSkill(agentsRoot, "user-gone");
  await fs.mkdir(claudeRoot, { recursive: true });
  await fs.symlink(userGone, path.join(claudeRoot, "user-gone"), "junction");
  await setClaudeSkillLinksEnabled(true);

  await fs.rm(gone, { recursive: true });
  await fs.rm(userGone, { recursive: true });
  const added = await writeSkill(agentsRoot, "added");
  const status = await syncClaudeSkillLinks();

  assert.deepEqual(status.linked, ["added", "astro"]);
  assert.equal(await exists(path.join(claudeRoot, "gone")), false);
  assert.equal(await isLinkTo(path.join(claudeRoot, "added"), added), true);
  // The user's own (now dangling) link is not ours to remove.
  assert.equal(
    (await fs.lstat(path.join(claudeRoot, "user-gone"))).isSymbolicLink(),
    true,
  );
});

test("turning linking off removes its links and keeps the skills", async () => {
  const astro = await writeSkill(agentsRoot, "astro");
  const replaced = await writeSkill(agentsRoot, "replaced");
  await setClaudeSkillLinksEnabled(true);
  // The user replaces one link with a real folder of their own.
  await fs.unlink(path.join(claudeRoot, "replaced"));
  await writeSkill(claudeRoot, "replaced");

  const status = await setClaudeSkillLinksEnabled(false);

  assert.equal(status.enabled, false);
  assert.deepEqual(status.linked, []);
  assert.equal(await exists(path.join(claudeRoot, "astro")), false);
  assert.equal(await exists(path.join(astro, "SKILL.md")), true);
  assert.equal(await exists(path.join(replaced, "SKILL.md")), true);
  assert.equal(
    await exists(path.join(claudeRoot, "replaced", "SKILL.md")),
    true,
  );
  assert.equal(await syncClaudeSkillLinks(), null);
});
