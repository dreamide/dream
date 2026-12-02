/**
 * Codex's Agent commands. Its app server lists none: slash commands are its
 * terminal UI's. These are the ones Dream runs through app-server requests
 * (chat/codex-commands.js runs them). Terminal commands that change what
 * Dream sets on each turn (`/model`, `/fast`, `/permissions`) or keeps
 * itself (`/rename`, `/undo`, `/new`) are left out: see
 * DREAM_OWNED_COMMANDS in index.js.
 */

/** @type {import("./index.js").AgentCommand[]} */
export const CODEX_COMMANDS = [
  {
    aliases: [],
    argumentHint: "<objective> | pause | resume | clear",
    description:
      "Set a goal Codex keeps working toward until it is done; with no objective, show the current goal",
    name: "goal",
    source: "builtin",
  },
  {
    aliases: [],
    argumentHint: "",
    description: "Summarize the conversation to free up context",
    name: "compact",
    source: "builtin",
  },
  {
    aliases: [],
    argumentHint: "[instructions]",
    description:
      "Review uncommitted changes, or what the instructions describe",
    name: "review",
    source: "builtin",
  },
  {
    aliases: [],
    argumentHint: "",
    description:
      "Show your Codex plan and how much of its usage limits is used",
    name: "status",
    source: "builtin",
  },
  {
    aliases: [],
    argumentHint: "",
    description: "List the MCP servers Codex has and whether each is connected",
    name: "mcp",
    source: "builtin",
  },
  {
    aliases: [],
    argumentHint: "",
    description: "Write an AGENTS.md guide to this repository",
    name: "init",
    source: "builtin",
  },
];

/** @returns {Promise<import("./catalog.js").AgentCatalog>} */
export const readCodexCatalog = async () => ({
  commands: CODEX_COMMANDS,
  skills: [],
});
