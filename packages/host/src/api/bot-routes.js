// The Bot routes (host/bots.js): list, create, change and remove a Bot, and
// read its instructions; its schedules (host/bot-scheduler.js); and its
// notifications (host/bot-notification-store.js).

import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import {
  botCreateRequestSchema,
  botIdOfRequestSchema,
  botIdRequestSchema,
  botNotificationsDeliverRequestSchema,
  botNotificationsReadRequestSchema,
  botRunPinRequestSchema,
  botScheduleCreateRequestSchema,
  botScheduleUpdateRequestSchema,
  botUpdateRequestSchema,
} from "@dream/protocol/schemas/bots.js";
import { CLIENT_ID_HEADER } from "@dream/protocol/schemas/catalog.js";
import { z } from "zod";
import {
  BotRunNotFoundError,
  BotScheduleInvalidError,
  BotScheduleNotFoundError,
  BotScheduleRefusedError,
} from "../host/bot-scheduler.js";
import { BotNotFoundError } from "../host/bots.js";
import { ManagedFolderError } from "../host/managed-folders.js";
import { handleJsonRoute, RouteError } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

/** Errors a Bot route answers with their own status. */
const asRouteError = (error) => {
  if (error instanceof BotNotFoundError)
    return new RouteError(error.message, 404);
  if (error instanceof ManagedFolderError)
    return new RouteError(error.message, 409);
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
 *   writeBotNotifications: Function }} [notifications] the bot catalog store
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
 *   writeBotNotifications: Function }} notifications
 * @param {(c: import("hono").Context) => string | null} origin
 */
function registerBotNotificationRoutes(app, notifications, origin) {
  registerRoute(app, HOST_ROUTES.listBotNotifications, (c) =>
    handleJsonRoute(
      c,
      botIdOfRequestSchema,
      async ({ botId }) => ({
        notifications: await notifications.listBotNotifications(botId),
      }),
      { errorMessage: "Unable to read the notifications.", errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.botNotificationSummary, (c) =>
    handleJsonRoute(
      c,
      z.object({}),
      () => notifications.botNotificationSummary(),
      {
        errorMessage: "Unable to read the notifications.",
        errorStatus: 500,
        missingBody: {},
      },
    ),
  );
  registerRoute(app, HOST_ROUTES.readBotNotifications, (c) =>
    handleJsonRoute(
      c,
      botNotificationsReadRequestSchema,
      async (data) => {
        const { marked } = await notifications.writeBotNotifications(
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
        const { notifications: delivered } =
          await notifications.writeBotNotifications({
            botIds,
            type: "deliver",
          });
        return { notifications: delivered };
      },
      { errorMessage: "Unable to claim the notifications.", errorStatus: 500 },
    ),
  );
}
