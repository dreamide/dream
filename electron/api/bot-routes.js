// The Bot routes (host/bots.js): list, create, change and remove a Bot, and
// read its instructions.
import { z } from "zod";
import { BotHomeError } from "../host/bot-homes.js";
import { BOT_PERMISSION_LIMITS, BotNotFoundError } from "../host/bots.js";
import { HOST_ROUTES } from "../shared/host-routes.js";
import { CLIENT_ID_HEADER } from "./catalog-routes.js";
import { mcpServerConfigSchema } from "./chat/schema.js";
import { handleJsonRoute, RouteError } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

const providerSchema = z.enum([
  "openai",
  "anthropic",
  "opencode",
  "grok",
  "antigravity",
]);
const reasoningEffortSchema = z
  .enum(["low", "medium", "high", "xhigh", "max"])
  .nullable();
const avatarSchema = z
  .object({
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    emoji: z.string().max(16).optional(),
  })
  .strict();
const nameSchema = z.string().trim().min(1).max(80);

export const botCreateRequestSchema = z.object({
  name: nameSchema,
  provider: providerSchema,
  model: z.string().min(1),
  reasoningEffort: reasoningEffortSchema.optional(),
  permissionLimit: z.enum(BOT_PERMISSION_LIMITS).optional(),
  instructions: z.string().max(20_000).optional(),
  avatar: avatarSchema.optional(),
  mcpServers: z.array(mcpServerConfigSchema).max(32).optional(),
});

export const botUpdateRequestSchema = z.object({
  id: z.string().min(1),
  name: nameSchema.optional(),
  provider: providerSchema.optional(),
  model: z.string().min(1).optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  permissionLimit: z.enum(BOT_PERMISSION_LIMITS).optional(),
  instructions: z.string().max(20_000).optional(),
  avatar: avatarSchema.optional(),
  mcpServers: z.array(mcpServerConfigSchema).max(32).optional(),
});

export const botIdRequestSchema = z.object({ id: z.string().min(1) });

/** Errors a Bot route answers with their own status. */
const asRouteError = (error) => {
  if (error instanceof BotNotFoundError)
    return new RouteError(error.message, 404);
  if (error instanceof BotHomeError) return new RouteError(error.message, 409);
  return error;
};

const handled = (handler) => async (data, c) => {
  try {
    return await handler(data, c);
  } catch (error) {
    throw asRouteError(error);
  }
};

/**
 * @param {import("hono").Hono} app
 * @param {ReturnType<typeof import("../host/bots.js").createBotService>} bots
 */
export function registerBotRoutes(app, bots) {
  const origin = (c) => c.req.header(CLIENT_ID_HEADER) ?? null;

  registerRoute(app, HOST_ROUTES.listBots, (c) =>
    handleJsonRoute(
      c,
      z.object({}).passthrough(),
      async () => ({ bots: await bots.list() }),
      { missingBody: {} },
    ),
  );
  registerRoute(app, HOST_ROUTES.createBot, (c) =>
    handleJsonRoute(
      c,
      botCreateRequestSchema,
      handled(async (data) => ({
        bot: await bots.create(data, { origin: origin(c) }),
      })),
      { errorMessage: "Unable to create the bot.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.updateBot, (c) =>
    handleJsonRoute(
      c,
      botUpdateRequestSchema,
      handled(async (data) => ({
        bot: await bots.update(data, { origin: origin(c) }),
      })),
      { errorMessage: "Unable to change the bot.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.removeBot, (c) =>
    handleJsonRoute(
      c,
      botIdRequestSchema,
      handled((data) => bots.remove(data, { origin: origin(c) })),
      { errorMessage: "Unable to remove the bot.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.botInstructions, (c) =>
    handleJsonRoute(
      c,
      botIdRequestSchema,
      handled((data) => bots.instructions(data)),
      {
        errorMessage: "Unable to read the bot's instructions.",
        errorStatus: 500,
      },
    ),
  );
}
