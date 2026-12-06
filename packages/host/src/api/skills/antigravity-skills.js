/**
 * Antigravity skill discovery.
 *
 * Antigravity CLI (`agy`) loads skills from:
 * - Project roots: `.gemini/skills`, `.agents/skills` (and aliases `.agent/`, `_agents/`, `_agent/`),
 *   plus project plugins in the same directories.
 * - User roots: `~/.gemini/config/skills`, `~/.gemini/antigravity-cli/skills`, `~/.gemini/skills`,
 *   `~/.agents/skills`, and user plugins under `~/.gemini/config/plugins` and `~/.gemini/antigravity-cli/plugins`.
 * - System roots: `~/.gemini/antigravity-cli/builtin/skills`.
 *
 * Precedence follows the CLI's documented order: the CLI's own user roots
 * (`~/.gemini/antigravity-cli/skills`, `~/.gemini/skills`) win over the
 * workspace, which wins over the personal `~/.gemini/config/skills` root, then
 * built-in skills. Plugin skills are named `<plugin>:<skill>` so they do not
 * compete for a name with the others.
 *
 * Each root is scanned one level deep (`<root>/<name>/SKILL.md`), as the CLI
 * does.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import {
  collectProjectAncestors,
  dedupeSkillsByName,
  directoryExists,
  getHomeDirectory,
  readTextFileIfSmall,
  scanSkillRoot,
  sortSkills,
} from "./scan.js";

const WORKSPACE_SKILL_ROOTS = [
  { directory: [".gemini", "skills"], source: "gemini" },
  { directory: [".agents", "skills"], source: "agents" },
  { directory: [".agent", "skills"], source: "agents" },
  { directory: ["_agents", "skills"], source: "agents" },
  { directory: ["_agent", "skills"], source: "agents" },
];

const WORKSPACE_PLUGIN_ROOTS = [
  { directory: [".gemini", "plugins"], source: "gemini" },
  { directory: [".agents", "plugins"], source: "agents" },
  { directory: [".agent", "plugins"], source: "agents" },
  { directory: ["_agents", "plugins"], source: "agents" },
  { directory: ["_agent", "plugins"], source: "agents" },
];

// The CLI only loads `<root>/<name>/SKILL.md`; nested skills need a manifest.
const SKILL_SCAN_DEPTH = 1;

const PLUGIN_MANIFEST_FILENAMES = [
  [".antigravity-plugin", "plugin.json"],
  [".gemini-plugin", "plugin.json"],
  ["plugin.json"],
];

export const getAntigravityConfigDirectory = () =>
  process.env.ANTIGRAVITY_CONFIG_DIR?.trim() ||
  process.env.GEMINI_CONFIG_DIR?.trim() ||
  path.join(getHomeDirectory(), ".gemini", "config");

export const getAntigravityCliDirectory = () =>
  process.env.ANTIGRAVITY_CLI_DIR?.trim() ||
  process.env.GEMINI_CLI_DIR?.trim() ||
  path.join(getHomeDirectory(), ".gemini", "antigravity-cli");

/**
 * Reads a small JSON object file. Returns null when the file is missing; a
 * file that exists but is not a JSON object also returns null and records why
 * in `errors`, so a broken config is reported instead of silently ignored.
 */
const readJsonObjectFile = async (filePath, errors) => {
  const text = await readTextFileIfSmall(filePath);
  if (text === null) {
    return null;
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
    errors.push(`Ignored ${filePath}: expected a JSON object.`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    errors.push(`Could not parse ${filePath}: ${reason}`);
  }
  return null;
};

export const readAntigravityConfig = (configDir, errors) =>
  readJsonObjectFile(path.join(configDir, "config.json"), errors);

const readPluginManifest = async (pluginDir, errors) => {
  for (const relativePath of PLUGIN_MANIFEST_FILENAMES) {
    const manifest = await readJsonObjectFile(
      path.join(pluginDir, ...relativePath),
      errors,
    );
    if (manifest) {
      return manifest;
    }
  }
  return null;
};

export const scanPluginSkillsDirectory = async ({
  config,
  defaultScope = "plugin",
  defaultSource = "gemini",
  directory,
  errors,
}) => {
  const root = path.resolve(directory);
  if (!(await directoryExists(root))) {
    return [];
  }

  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }

  const pluginSkills = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      continue;
    }
    if (entry.name.startsWith(".")) {
      continue;
    }

    const pluginId = entry.name;
    const pluginDir = path.join(root, pluginId);
    const skillsDir = path.join(pluginDir, "skills");

    let enabled = true;
    const configPlugin = config?.plugins?.[pluginId];
    if (typeof configPlugin?.enabled === "boolean") {
      enabled = configPlugin.enabled;
    } else {
      const manifest = await readPluginManifest(pluginDir, errors);
      if (manifest?.disabled === true) {
        enabled = false;
      }
    }

    const discovered = await scanSkillRoot({
      directory: skillsDir,
      maxDepth: SKILL_SCAN_DEPTH,
      scope: defaultScope,
      source: defaultSource,
    });

    for (const skill of discovered) {
      const prefix = `${pluginId}:`;
      const qualifiedName = skill.name
        .toLowerCase()
        .startsWith(prefix.toLowerCase())
        ? skill.name
        : `${prefix}${skill.name}`;
      pluginSkills.push({
        ...skill,
        enabled: enabled ? skill.enabled : false,
        name: qualifiedName,
        pluginId,
        scope: defaultScope,
      });
    }
  }

  return pluginSkills;
};

export const discoverAntigravitySkills = async ({ projectPath } = {}) => {
  const home = getHomeDirectory();
  const configDir = getAntigravityConfigDirectory();
  const cliDir = getAntigravityCliDirectory();
  const errors = [];
  const config = await readAntigravityConfig(configDir, errors);

  const ancestors = projectPath
    ? await collectProjectAncestors(projectPath)
    : [];

  const scanRoot = (directory, scope, source) =>
    scanSkillRoot({ directory, maxDepth: SKILL_SCAN_DEPTH, scope, source });
  const scanPlugins = (directory, source) =>
    scanPluginSkillsDirectory({
      config,
      defaultSource: source,
      directory,
      errors,
    });

  const projectSkillPromises = [];
  const projectPluginPromises = [];

  for (const ancestor of ancestors) {
    for (const root of WORKSPACE_SKILL_ROOTS) {
      projectSkillPromises.push(
        scanRoot(
          path.join(ancestor, ...root.directory),
          "project",
          root.source,
        ),
      );
    }

    for (const root of WORKSPACE_PLUGIN_ROOTS) {
      projectPluginPromises.push(
        scanPlugins(path.join(ancestor, ...root.directory), root.source),
      );
    }
  }

  // The CLI's own user roots outrank the workspace.
  const cliUserSkillPromises = [
    scanRoot(path.join(cliDir, "skills"), "user", "gemini"),
    scanRoot(path.join(home, ".gemini", "skills"), "user", "gemini"),
  ];

  // The personal roots shared with the Antigravity App rank below the
  // workspace.
  const personalSkillPromises = [
    scanRoot(path.join(configDir, "skills"), "user", "gemini"),
    scanRoot(path.join(home, ".agents", "skills"), "user", "agents"),
  ];

  const userPluginPromises = [
    scanPlugins(path.join(configDir, "plugins"), "gemini"),
    scanPlugins(path.join(cliDir, "plugins"), "gemini"),
  ];

  const systemSkillPromises = [
    scanRoot(path.join(cliDir, "builtin", "skills"), "system", "gemini"),
  ];

  const [
    cliUserSkillResults,
    projectSkillResults,
    personalSkillResults,
    projectPluginResults,
    userPluginResults,
    systemSkillResults,
  ] = await Promise.all([
    Promise.all(cliUserSkillPromises),
    Promise.all(projectSkillPromises),
    Promise.all(personalSkillPromises),
    Promise.all(projectPluginPromises),
    Promise.all(userPluginPromises),
    Promise.all(systemSkillPromises),
  ]);

  // dedupeSkillsByName keeps the first occurrence, so this order is the
  // precedence order.
  const combined = [
    ...cliUserSkillResults.flat(),
    ...projectSkillResults.flat(),
    ...personalSkillResults.flat(),
    ...projectPluginResults.flat(),
    ...userPluginResults.flat(),
    ...systemSkillResults.flat(),
  ];

  return { errors, skills: sortSkills(dedupeSkillsByName(combined)) };
};
