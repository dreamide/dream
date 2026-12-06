/**
 * Makes personal `~/.agents/skills` skills available to Claude Code, which
 * only loads `<config dir>/skills`, by linking each one into that folder.
 *
 * Off unless the user turns it on. The rules that keep it safe:
 * - Only adds links. Anything already at `~/.claude/skills/<name>` is left
 *   alone and reported as a conflict, including the user's own links.
 * - Only removes links it created, recorded in a manifest in the host's data
 *   directory, and only while the entry is still a link to the recorded
 *   target. Removing a link (unlink) never touches the folder it points to.
 * - Never writes into a project: links there would show up in the
 *   repository. Project `.agents/skills` reach Claude by being read when
 *   mentioned (see claude-skills.js).
 *
 * On Windows the links are directory junctions, which need no elevation.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { requireHostDataDirectory } from "../../host/host-paths.js";
import { getClaudeConfigDirectory } from "./claude-skills.js";
import { getHomeDirectory, SKILL_FILE_NAME } from "./scan.js";

const MANIFEST_FILE_NAME = "claude-skill-links.json";

export const getAgentsUserSkillsDirectory = () =>
  path.join(getHomeDirectory(), ".agents", "skills");

const getClaudeUserSkillsDirectory = () =>
  path.join(getClaudeConfigDirectory(), "skills");

const getManifestPath = () =>
  path.join(requireHostDataDirectory(), MANIFEST_FILE_NAME);

const normalizeLinkTarget = (target) => {
  // Junction targets can come back in NT form (`\\?\C:\...`).
  const resolved = path.resolve(target.replace(/^\\\\\?\\/, ""));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
};

const sameTarget = (left, right) =>
  normalizeLinkTarget(left) === normalizeLinkTarget(right);

const readManifest = async () => {
  try {
    const parsed = JSON.parse(await fs.readFile(getManifestPath(), "utf8"));
    const links =
      parsed?.links && typeof parsed.links === "object" ? parsed.links : {};
    return {
      enabled: parsed?.enabled === true,
      links: Object.fromEntries(
        Object.entries(links).filter(
          ([name, target]) =>
            typeof name === "string" && typeof target === "string",
        ),
      ),
    };
  } catch {
    return { enabled: false, links: {} };
  }
};

const writeManifest = async (manifest) => {
  const manifestPath = getManifestPath();
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
};

/** `<name> -> folder` for each `~/.agents/skills/<name>/SKILL.md`. */
const listAgentsSkillFolders = async () => {
  const root = getAgentsUserSkillsDirectory();
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return new Map();
  }
  const folders = new Map();
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      continue;
    }
    const directory = path.join(root, entry.name);
    try {
      if ((await fs.stat(path.join(directory, SKILL_FILE_NAME))).isFile()) {
        folders.set(entry.name, directory);
      }
    } catch {
      // Not a skill folder.
    }
  }
  return folders;
};

/**
 * What is at `~/.claude/skills/<name>`: nothing, a link (with its target),
 * or something else.
 */
const inspectEntry = async (entryPath) => {
  let stat;
  try {
    stat = await fs.lstat(entryPath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { kind: "missing" };
    }
    return { kind: "other" };
  }
  if (!stat.isSymbolicLink()) {
    return { kind: "other" };
  }
  try {
    return { kind: "link", target: await fs.readlink(entryPath) };
  } catch {
    return { kind: "other" };
  }
};

const isOwnedLink = (entry, target) =>
  entry.kind === "link" && sameTarget(entry.target, target);

/**
 * Compares `~/.agents/skills` with `~/.claude/skills` and, when `apply` is
 * set, creates the missing links and removes links whose skill is gone.
 */
const reconcile = async (manifest, { apply }) => {
  const claudeRoot = getClaudeUserSkillsDirectory();
  const folders = await listAgentsSkillFolders();
  const owned = { ...manifest.links };
  const linked = [];
  const alreadyAvailable = [];
  const conflicts = [];
  const pending = [];
  const errors = [];

  for (const [name, target] of Object.entries(owned)) {
    const entryPath = path.join(claudeRoot, name);
    const entry = await inspectEntry(entryPath);
    if (!isOwnedLink(entry, target)) {
      // Removed or replaced by someone else: no longer ours to manage.
      delete owned[name];
      continue;
    }
    const source = folders.get(name);
    if (source && sameTarget(source, target)) {
      continue;
    }
    if (!apply) {
      continue;
    }
    try {
      await fs.unlink(entryPath);
      delete owned[name];
    } catch (error) {
      errors.push(`Could not remove the link ${entryPath}: ${error.message}`);
    }
  }

  for (const [name, source] of folders) {
    const entryPath = path.join(claudeRoot, name);
    if (owned[name]) {
      linked.push(name);
      continue;
    }
    const entry = await inspectEntry(entryPath);
    if (entry.kind === "link" && sameTarget(entry.target, source)) {
      alreadyAvailable.push(name);
      continue;
    }
    if (entry.kind !== "missing") {
      conflicts.push({ name, path: entryPath });
      continue;
    }
    if (!apply) {
      pending.push(name);
      continue;
    }
    try {
      await fs.mkdir(claudeRoot, { recursive: true });
      await fs.symlink(source, entryPath, "junction");
      owned[name] = source;
      linked.push(name);
    } catch (error) {
      errors.push(`Could not link ${name}: ${error.message}`);
    }
  }

  return {
    owned,
    status: {
      agentsDirectory: getAgentsUserSkillsDirectory(),
      alreadyAvailable: alreadyAvailable.sort(),
      claudeDirectory: claudeRoot,
      conflicts: conflicts.sort((a, b) => a.name.localeCompare(b.name)),
      errors,
      linked: linked.sort(),
      pending: pending.sort(),
    },
  };
};

const sameLinks = (left, right) => {
  const leftKeys = Object.keys(left);
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every((key) => right[key] === left[key])
  );
};

/**
 * Brings the links up to date when linking is on. Called before Claude's
 * skills are listed, so a skill added to `~/.agents/skills` is linked the
 * next time the catalog refreshes. Never throws.
 */
export const syncClaudeSkillLinks = async () => {
  try {
    const manifest = await readManifest();
    if (!manifest.enabled) {
      return null;
    }
    const { owned, status } = await reconcile(manifest, { apply: true });
    if (!sameLinks(owned, manifest.links)) {
      await writeManifest({ enabled: true, links: owned });
    }
    return status;
  } catch {
    return null;
  }
};

/** Whether linking is on, and what it has linked or would link. */
export const getClaudeSkillLinkStatus = async () => {
  const manifest = await readManifest();
  const { status } = await reconcile(manifest, { apply: false });
  return { enabled: manifest.enabled, ...status };
};

/**
 * Turns linking on (linking every personal `.agents` skill Claude does not
 * already have) or off (removing exactly the links it created).
 */
export const setClaudeSkillLinksEnabled = async (enabled) => {
  const manifest = await readManifest();
  if (enabled) {
    const { owned, status } = await reconcile(
      { enabled: true, links: manifest.links },
      { apply: true },
    );
    await writeManifest({ enabled: true, links: owned });
    return { enabled: true, ...status };
  }

  const claudeRoot = getClaudeUserSkillsDirectory();
  const remaining = {};
  const errors = [];
  for (const [name, target] of Object.entries(manifest.links)) {
    const entryPath = path.join(claudeRoot, name);
    if (!isOwnedLink(await inspectEntry(entryPath), target)) {
      continue;
    }
    try {
      await fs.unlink(entryPath);
    } catch (error) {
      remaining[name] = target;
      errors.push(`Could not remove the link ${entryPath}: ${error.message}`);
    }
  }
  await writeManifest({ enabled: false, links: remaining });
  const { status } = await reconcile(
    { enabled: false, links: remaining },
    { apply: false },
  );
  return { enabled: false, ...status, errors: [...errors, ...status.errors] };
};
