/**
 * The command catalog: the Agent commands a provider offers for a project,
 * the `/` menu.
 *
 * Each provider's own list is the source of truth (catalog.js reads it:
 * Claude's `supportedCommands()`, Grok's `available_commands_update`,
 * OpenCode's command list); Codex's app server has none, so its commands are
 * the ones Dream maps to app-server requests (chat/codex-commands.js).
 *
 * Skills are offered as `$name` mentions, never here: the readers split off
 * the skills Claude and Grok list beside their commands, and a name the
 * provider's Skill catalog lists as a skill is left out too. So are the
 * provider's commands Dream does not run (DREAM_OWNED_COMMANDS).
 *
 * Claude and Grok still run a skill typed as `/name`, as they run a command,
 * so those skills are returned apart as `skillCommands` for command dispatch
 * to match, and not shown.
 */

import { listProviderSkills } from "../skills/index.js";
import { CATALOG_PROVIDERS, readAgentCatalog } from "./catalog.js";

/**
 * @typedef {{
 *   name: string,
 *   description: string,
 *   argumentHint: string,
 *   aliases: string[],
 *   source: "builtin" | "custom",
 * }} AgentCommand
 */

/**
 * Provider commands Dream leaves out of the catalog, so typing one sends it
 * as ordinary text. Two kinds:
 * - commands that change what Dream owns: the model, effort, speed and
 *   access it sets on every turn, and the chat's title and history. Run in
 *   the agent's session they would leave Dream showing one thing while the
 *   agent does another, until Dream's next turn quietly undid them.
 * - commands for the provider's terminal app, which do nothing useful in a
 *   chat, or that only run in the provider's own hosted sessions.
 * Matched by name, so a user's own command with one of these names is left
 * out too: Grok does not say which commands are built in.
 */
export const DREAM_OWNED_COMMANDS = Object.freeze({
  anthropic: [
    // What Dream sets on each turn.
    "config",
    "effort",
    "fast",
    "model",
    // The chat's title and history.
    "clear",
    "rename",
    // Claude Code's terminal app and hosted sessions.
    "__remote-workflow",
    "color",
    "doctor",
    "focus",
    "heapdump",
    "reload-plugins",
    "workflow-launch-exec",
  ],
  grok: [
    // What Dream sets on each turn.
    "always-approve",
    // Grok Build's terminal app.
    "statusline",
  ],
  openai: [],
  opencode: [],
});

const isDreamOwned = (provider, name) =>
  (DREAM_OWNED_COMMANDS[provider] ?? []).includes(name.toLowerCase());

export const COMMAND_PROVIDERS = CATALOG_PROVIDERS;

/**
 * Keeps one entry per name, drops the provider's skills (not the command
 * files its Skill catalog also lists, which are commands), and puts built-ins
 * before the user's own commands, each in the provider's order. `source` is
 * "builtin" only where the provider says so (Grok does not).
 * @param {AgentCommand[]} commands
 * @param {{ name: string, kind?: string }[]} skills
 */
export const settleCommandList = (commands, skills = []) => {
  const skillNames = new Set(
    skills
      .filter((skill) => skill.kind !== "command")
      .map((skill) => skill.name.toLowerCase()),
  );
  const seen = new Set();
  const kept = [];
  for (const command of commands) {
    const key = command.name.toLowerCase();
    if (seen.has(key) || skillNames.has(key)) continue;
    seen.add(key);
    kept.push(command);
  }
  return [
    ...kept.filter((command) => command.source === "builtin"),
    ...kept.filter((command) => command.source !== "builtin"),
  ];
};

const readSkills = async (provider, projectPath) => {
  try {
    return (await listProviderSkills({ projectPath, provider })).skills;
  } catch {
    return [];
  }
};

const toSkillCommand = (skill) => ({
  aliases: [],
  argumentHint: skill.argumentHint ?? "",
  description: skill.description ?? "",
  name: skill.name,
  source: "custom",
});

/**
 * @returns {Promise<{
 *   provider: string,
 *   commands: AgentCommand[],
 *   skillCommands: AgentCommand[],
 *   errors: string[],
 * }>}
 */
export const listProviderCommands = async ({
  force = false,
  projectPath,
  provider,
}) => {
  const [catalog, skills] = await Promise.all([
    readAgentCatalog({ force, projectPath, provider }),
    readSkills(provider, projectPath),
  ]);
  const offered = catalog.commands.filter(
    (command) => !isDreamOwned(provider, command.name),
  );
  const commands = settleCommandList(offered, skills);
  // What the CLI lists as a command but the Skill catalog knows as a skill
  // (one only the user may invoke, which Claude's skill list leaves out).
  const kept = new Set(commands.map((command) => command.name));
  return {
    commands,
    errors: catalog.errors,
    provider,
    skillCommands: [
      ...catalog.skills.map(toSkillCommand),
      ...offered.filter((command) => !kept.has(command.name)),
    ],
  };
};
