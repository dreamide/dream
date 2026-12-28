/**
 * OpenCode's Agent commands, from its server's command list for the project:
 * its own (`init`, `review`, …) and the user's and project's command files.
 * OpenCode does not mark which are its own. Its skills are not in this list
 * (skills/opencode-skills.js reads them).
 */

import { openCodeCli } from "../providers/opencode-cli.js";
import { withOpenCodeServer } from "../providers/opencode-server.js";
import { isCliCommandAvailable } from "../shared/cli.js";

/** @returns {import("./index.js").AgentCommand | null} */
export const toOpenCodeAgentCommand = (command) =>
  typeof command?.name === "string" && command.name
    ? {
        aliases: [],
        argumentHint: "",
        description:
          typeof command.description === "string" ? command.description : "",
        name: command.name,
        source: "custom",
      }
    : null;

/** @returns {Promise<import("./catalog.js").AgentCatalog>} */
export const readOpenCodeCatalog = async ({
  projectPath,
  withServer = withOpenCodeServer,
}) => {
  if (!(await isCliCommandAvailable("opencode"))) {
    return { commands: [], skills: [] };
  }
  const cli = await openCodeCli();
  const commands = await cli.commands(projectPath, withServer);
  return {
    commands: commands.map(toOpenCodeAgentCommand).filter(Boolean),
    skills: [],
  };
};
