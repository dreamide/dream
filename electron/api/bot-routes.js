// The Bot routes (host/bots.js): list, create, change and remove a Bot, and
// read its instructions; its schedules (host/bot-scheduler.js); and its
// notifications (host/bot-notification-store.js).
import { z } from "zod";
import { BotHomeError } from "../host/bot-homes.js";
import {
  BotRunNotFoundError,
  BotScheduleInvalidError,
  BotScheduleNotFoundError,
  BotScheduleRefusedError,
} from "../host/bot-scheduler.js";
import { BOT_PERMISSION_LIMITS, BotNotFoundError } from "../host/bots.js";
import {
  BOT_SCHEDULE_KINDS,
  BOT_SCHEDULE_MISSED_POLICIES,
} from "../shared/bot-schedule-times.js";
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
const modelSpeedSchema = z.enum(["standard", "fast"]);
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
    image: z
      .string()
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/)
      .max(200_000)
      .optional(),
  })
  .strict();
const nameSchema = z.string().trim().min(1).max(80);

export const botCreateRequestSchema = z.object({
  name: nameSchema,
  provider: providerSchema,
  model: z.string().min(1),
  modelSpeed: modelSpeedSchema.optional(),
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
  modelSpeed: modelSpeedSchema.optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  permissionLimit: z.enum(BOT_PERMISSION_LIMITS).optional(),
  instructions: z.string().max(20_000).optional(),
  avatar: avatarSchema.optional(),
  mcpServers: z.array(mcpServerConfigSchema).max(32).optional(),
});

export const botIdRequestSchema = z.object({ id: z.string().min(1) });

const scheduleFields = {
  kind: z.enum(BOT_SCHEDULE_KINDS),
  spec: z.string().trim().min(1).max(200),
  timezone: z.string().min(1).max(100),
  prompt: z.string().trim().min(1).max(20_000),
  missedPolicy: z.enum(BOT_SCHEDULE_MISSED_POLICIES),
  enabled: z.boolean(),
};

export const botScheduleCreateRequestSchema = z.object({
  botId: z.string().min(1),
  ...scheduleFields,
  missedPolicy: scheduleFields.missedPolicy.optional(),
  enabled: scheduleFields.enabled.optional(),
});

export const botScheduleUpdateRequestSchema = z
  .object(scheduleFields)
  .partial()
  .extend({
    id: z.string().min(1),
    expectedUpdatedAt: z.string().min(1).optional(),
  });

export const botIdOfRequestSchema = z.object({ botId: z.string().min(1) });

export const botRunPinRequestSchema = z.object({
  id: z.string().min(1),
  pinned: z.boolean(),
});

export const botNotificationsDeliverRequestSchema = z.object({
  /** The Bots the client knows, whose notifications it can show. */
  botIds: z.array(z.string().min(1)).max(500),
});

export const botNotificationsReadRequestSchema = z.object({
  botId: z.string().min(1),
  /** The ones to mark; all of the Bot's when absent. */
  ids: z.array(z.string().min(1)).max(500).optional(),
});

/** Errors a Bot route answers with their own status. */
const asRouteError = (error) => {
  if (error instanceof BotNotFoundError)
    return new RouteError(error.message, 404);
  if (error instanceof BotHomeError) return new RouteError(error.message, 409);
  if (
    error instanceof BotScheduleNotFoundError ||
    error instanceof BotRunNotFoundError
  )
    return new RouteError(error.message, 404);
  if (error instanceof BotScheduleInvalidError)
    return new RouteError(error.code, 400);
  if (error instanceof BotScheduleRefusedError)
    return new RouteError(error.code, 409);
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
 * @param {ReturnType<typeof import("../host/bot-scheduler.js").createBotScheduler>} [schedules]
 * @param {{ listBotNotifications: Function, botNotificationSummary: Function,
 *   writeBotNotifications: Function }} [notifications] the host catalog
 */
export function registerBotRoutes(app, bots, schedules, notifications) {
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
  if (notifications) registerBotNotificationRoutes(app, notifications, origin);
  if (!schedules) return;

  registerRoute(app, HOST_ROUTES.listBotSchedules, (c) =>
    handleJsonRoute(
      c,
      botIdOfRequestSchema,
      handled((data) => schedules.list(data)),
      { errorMessage: "Unable to read the schedules.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.createBotSchedule, (c) =>
    handleJsonRoute(
      c,
      botScheduleCreateRequestSchema,
      handled((data) => schedules.create(data, { origin: origin(c) })),
      { errorMessage: "Unable to create the schedule.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.updateBotSchedule, (c) =>
    handleJsonRoute(
      c,
      botScheduleUpdateRequestSchema,
      handled((data) => schedules.update(data, { origin: origin(c) })),
      { errorMessage: "Unable to change the schedule.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.removeBotSchedule, (c) =>
    handleJsonRoute(
      c,
      botIdRequestSchema,
      handled((data) => schedules.remove(data, { origin: origin(c) })),
      { errorMessage: "Unable to remove the schedule.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.runBotSchedule, (c) =>
    handleJsonRoute(
      c,
      botIdRequestSchema,
      handled((data) => schedules.runNow(data, { origin: origin(c) })),
      { errorMessage: "Unable to run the schedule.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.listBotRuns, (c) =>
    handleJsonRoute(
      c,
      botIdOfRequestSchema,
      handled((data) => schedules.runs(data)),
      { errorMessage: "Unable to read the bot's runs.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.botScheduleSummary, (c) =>
    handleJsonRoute(
      c,
      z.object({}),
      handled(() => schedules.summary()),
      {
        errorMessage: "Unable to read the schedules.",
        errorStatus: 500,
        missingBody: {},
      },
    ),
  );
  registerRoute(app, HOST_ROUTES.pinBotRun, (c) =>
    handleJsonRoute(
      c,
      botRunPinRequestSchema,
      handled((data) => schedules.pin(data, { origin: origin(c) })),
      { errorMessage: "Unable to pin the run.", errorStatus: 500 },
    ),
  );
}

/**
 * @param {import("hono").Hono} app
 * @param {{ listBotNotifications: Function, botNotificationSummary: Function,
 *   writeBotNotifications: Function }} catalog
 * @param {(c: import("hono").Context) => string | null} origin
 */
function registerBotNotificationRoutes(app, catalog, origin) {
  registerRoute(app, HOST_ROUTES.listBotNotifications, (c) =>
    handleJsonRoute(
      c,
      botIdOfRequestSchema,
      async ({ botId }) => ({
        notifications: await catalog.listBotNotifications(botId),
      }),
      { errorMessage: "Unable to read the notifications.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.botNotificationSummary, (c) =>
    handleJsonRoute(c, z.object({}), () => catalog.botNotificationSummary(), {
      errorMessage: "Unable to read the notifications.",
      errorStatus: 500,
      missingBody: {},
    }),
  );
  registerRoute(app, HOST_ROUTES.readBotNotifications, (c) =>
    handleJsonRoute(
      c,
      botNotificationsReadRequestSchema,
      async (data) => {
        const { marked } = await catalog.writeBotNotifications(
          { type: "read", ...data },
          { origin: origin(c) },
        );
        return { marked };
      },
      { errorMessage: "Unable to mark the notifications.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.deliverBotNotifications, (c) =>
    handleJsonRoute(
      c,
      botNotificationsDeliverRequestSchema,
      async ({ botIds }) => {
        const { notifications } = await catalog.writeBotNotifications({
          botIds,
          type: "deliver",
        });
        return { notifications };
      },
      { errorMessage: "Unable to claim the notifications.", errorStatus: 500 },
    ),
  );
}
