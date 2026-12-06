/**
 * What Claude Code lists for a project, read on a query that is never sent a
 * message (a CLI start, no model call):
 * - its skills, from `reloadSkills()`: the user's and project's, its plugins'
 *   (`plugin:name`) and its own bundled ones;
 * - its Agent commands: what `supportedCommands()` lists that is not a
 *   skill, since that list holds both.
 */

import { query } from "@anthropic-ai/claude-agent-sdk";
import { resolveCliCommandPath } from "../shared/cli.js";

const READ_TIMEOUT_MS = 30_000;

const asString = (value) => (typeof value === "string" ? value : "");

const hasName = (entry) => typeof entry?.name === "string" && entry.name;

/** @returns {import("./index.js").AgentCommand} */
const toAgentCommand = (command) => ({
  aliases: Array.isArray(command.aliases)
    ? command.aliases.filter((alias) => typeof alias === "string")
    : [],
  argumentHint: asString(command.argumentHint),
  description: asString(command.description),
  name: command.name,
  source: command.builtin === true ? "builtin" : "custom",
});

/** @returns {import("./catalog.js").CatalogSkill} */
const toCatalogSkill = (skill) => {
  const separator = skill.name.indexOf(":");
  const pluginId = separator > 0 ? skill.name.slice(0, separator) : undefined;
  return {
    argumentHint: asString(skill.argumentHint),
    description: asString(skill.description),
    name: skill.name,
    ...(pluginId ? { pluginId } : {}),
    scope: pluginId ? "plugin" : skill.builtin === true ? "system" : "user",
  };
};

/** @returns {Promise<import("./catalog.js").AgentCatalog>} */
export const readClaudeCatalog = async ({ projectPath, runQuery = query }) => {
  const executable = await resolveCliCommandPath("claude");
  if (!executable) return { commands: [], skills: [] };
  const abortController = new AbortController();
  const closed = new Promise((resolve) =>
    abortController.signal.addEventListener("abort", resolve, { once: true }),
  );
  // Input that sends nothing and ends when the read is done.
  const noMessages = {
    [Symbol.asyncIterator]: () => ({
      next: () => closed.then(() => ({ done: true, value: undefined })),
    }),
  };
  const timeout = setTimeout(() => abortController.abort(), READ_TIMEOUT_MS);
  try {
    const session = runQuery({
      options: {
        abortController,
        ...(projectPath ? { cwd: projectPath } : {}),
        env: { ...process.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },
        pathToClaudeCodeExecutable: executable,
        persistSession: false,
        settingSources: ["user", "project", "local"],
      },
      prompt: noMessages,
    });
    const listed = (await session.supportedCommands()).filter(hasName);
    const skills = ((await session.reloadSkills())?.skills ?? []).filter(
      hasName,
    );
    const skillNames = new Set(skills.map((skill) => skill.name));
    return {
      commands: listed
        .filter((command) => !skillNames.has(command.name))
        .map(toAgentCommand),
      skills: skills.map(toCatalogSkill),
    };
  } finally {
    clearTimeout(timeout);
    abortController.abort();
  }
};
