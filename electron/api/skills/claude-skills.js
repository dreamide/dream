/**
 * Claude Code skill discovery.
 *
 * Claude Code loads skills from `<config dir>/skills` (user scope) and
 * `<dir>/.claude/skills` for the working directory and each ancestor up to
 * the repository root (project scope), plus legacy `commands/*.md` files in
 * the same two places. It does not read `.agents/skills`.
 *
 * The Agent SDK's init handshake only reports skill names, so the same
 * locations are scanned directly. The user root wins on name collisions,
 * matching the CLI's enterprise > personal > project precedence.
 *
 * Skills in `~/.agents/skills` and in `.agents/skills` up the project tree
 * are listed after Claude's own, marked `readByPath`: Claude cannot load
 * them, so a mention points it at the SKILL.md to read instead. A personal
 * one linked into `~/.claude/skills` (claude-links.js) is found there first
 * and loads natively. *
 * Installed plugins' skills (`plugin:name`) are read from each plugin's
 * folder by discoverClaudePluginSkills; which plugins are on is Claude's
 * call, so the catalog keeps only the names Claude lists (skills/index.js).
 */

import path from "node:path";
import {
  buildSkillFromFile,
  collectProjectAncestors,
  dedupeSkillsByName,
  getHomeDirectory,
  readTextFileIfSmall,
  scanCommandRoot,
  scanSkillRoot,
  sortSkills,
} from "./scan.js";

export const getClaudeConfigDirectory = () =>
  process.env.CLAUDE_CONFIG_DIR?.trim() ||
  path.join(getHomeDirectory(), ".claude");

const readJson = async (filePath) => {
  const text = await readTextFileIfSmall(filePath);
  if (text === null) {
    return null;
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
};

/**
 * Reads `skillOverrides` from every Claude settings file that applies, later
 * files overriding earlier ones (user < project < local).
 */
export const readClaudeSkillOverrides = async ({
  configDirectory,
  ancestors,
}) => {
  const settingsFiles = [path.join(configDirectory, "settings.json")];
  for (const directory of [...ancestors].reverse()) {
    settingsFiles.push(
      path.join(directory, ".claude", "settings.json"),
      path.join(directory, ".claude", "settings.local.json"),
    );
  }

  const overrides = {};
  for (const filePath of settingsFiles) {
    const settings = await readJson(filePath);
    const map = settings?.skillOverrides;
    if (!map || typeof map !== "object") {
      continue;
    }
    for (const [name, value] of Object.entries(map)) {
      if (typeof value === "string") {
        overrides[name] = value.trim().toLowerCase();
      }
    }
  }
  return overrides;
};

export const applyClaudeSkillOverride = (skill, override) => {
  switch (override) {
    case "off":
      return { ...skill, enabled: false };
    case "user-invocable-only":
      return { ...skill, userInvocationOnly: true };
    default:
      return skill;
  }
};

export const discoverClaudeSkills = async ({ projectPath } = {}) => {
  const configDirectory = getClaudeConfigDirectory();
  const ancestors = projectPath
    ? await collectProjectAncestors(projectPath)
    : [];

  const roots = [
    scanSkillRoot({
      directory: path.join(configDirectory, "skills"),
      scope: "user",
      source: "claude",
    }),
    scanCommandRoot({
      directory: path.join(configDirectory, "commands"),
      scope: "user",
      source: "claude",
    }),
  ];
  for (const directory of ancestors) {
    roots.push(
      scanSkillRoot({
        directory: path.join(directory, ".claude", "skills"),
        maxDepth: 2,
        scope: "project",
        source: "claude",
      }),
      scanCommandRoot({
        directory: path.join(directory, ".claude", "commands"),
        scope: "project",
        source: "claude",
      }),
    );
  }
  const agentsRoots = [
    scanSkillRoot({
      directory: path.join(getHomeDirectory(), ".agents", "skills"),
      scope: "user",
      source: "agents",
    }),
    ...ancestors.map((directory) =>
      scanSkillRoot({
        directory: path.join(directory, ".agents", "skills"),
        maxDepth: 2,
        scope: "project",
        source: "agents",
      }),
    ),
  ].map((scan) =>
    scan.then((skills) =>
      skills.map((skill) => ({ ...skill, readByPath: true })),
    ),
  );
  roots.push(...agentsRoots);

  const [overrides, ...results] = await Promise.all([
    readClaudeSkillOverrides({ ancestors, configDirectory }),
    ...roots,
  ]);

  const skills = dedupeSkillsByName(results.flat()).map((skill) =>
    applyClaudeSkillOverride(skill, overrides[skill.name]),
  );
  return { errors: [], skills: sortSkills(skills) };
};

const samePath = (left, right) => {
  const normalize = (value) => {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  return normalize(left) === normalize(right);
};

/**
 * Where each installed plugin is, from Claude's `installed_plugins.json`:
 * the install for this project when it has one, else the user's.
 */
const readPluginInstalls = async ({ configDirectory, projectPath }) => {
  const manifest = await readJson(
    path.join(configDirectory, "plugins", "installed_plugins.json"),
  );
  const installs = [];
  for (const entries of Object.values(manifest?.plugins ?? {})) {
    if (!Array.isArray(entries)) continue;
    const applies = entries.filter(
      (entry) =>
        typeof entry?.installPath === "string" &&
        (entry.scope === "user" ||
          (projectPath &&
            typeof entry.projectPath === "string" &&
            samePath(entry.projectPath, projectPath))),
    );
    const chosen =
      applies.find((entry) => entry.scope !== "user") ?? applies[0];
    if (chosen) installs.push(chosen.installPath);
  }
  return installs;
};

const readSkillFolder = async (directory) => {
  const filePath = path.join(directory, "SKILL.md");
  const text = await readTextFileIfSmall(filePath);
  return text === null
    ? null
    : buildSkillFromFile({ filePath, scope: "plugin", source: "claude", text });
};

/** One plugin's skills, from the folders its manifest names or `skills/`. */
const scanPluginSkills = async (installPath) => {
  const plugin = await readJson(
    path.join(installPath, ".claude-plugin", "plugin.json"),
  );
  const pluginName =
    typeof plugin?.name === "string" && plugin.name
      ? plugin.name
      : path.basename(path.dirname(installPath));
  const listed = [plugin?.skills]
    .flat()
    .filter((entry) => typeof entry === "string" && entry);
  const skills = listed.length
    ? (
        await Promise.all(
          listed.map((entry) =>
            readSkillFolder(path.resolve(installPath, entry)),
          ),
        )
      ).filter(Boolean)
    : await scanSkillRoot({
        directory: path.join(installPath, "skills"),
        scope: "plugin",
        source: "claude",
      });
  return skills.map((skill) => ({
    ...skill,
    name: `${pluginName}:${skill.name}`,
    pluginId: pluginName,
  }));
};

/** Every installed plugin's skills, named as Claude names them. */
export const discoverClaudePluginSkills = async ({ projectPath } = {}) => {
  const installs = await readPluginInstalls({
    configDirectory: getClaudeConfigDirectory(),
    projectPath,
  });
  const skills = await Promise.all(installs.map(scanPluginSkills));
  return skills.flat();
};
