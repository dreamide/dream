import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { commandsRequestSchema } from "@dream/protocol/schemas/commands.js";
import { listProviderCommands } from "./commands/index.js";
import { handleJsonRoute } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

export const registerCommandsRoutes = (app) => {
  registerRoute(app, HOST_ROUTES.commands, (c) =>
    handleJsonRoute(
      c,
      commandsRequestSchema,
      // The `/` menu: skills the provider also runs as `/name` are matched
      // at dispatch, never offered.
      async (data) => {
        const { commands, errors, provider } = await listProviderCommands({
          force: data.force ?? false,
          projectPath: data.projectPath?.trim() || undefined,
          provider: data.provider,
        });
        return { commands, errors, provider };
      },
      {
        errorStatus: 500,
        invalidMessage: "Invalid commands request.",
        missingBody: {},
      },
    ),
  );
};
