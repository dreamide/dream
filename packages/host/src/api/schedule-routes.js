// Schedules over the Host's API (host/schedules.js), and the mark a chat
// one of them started carries until the user opens it.
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import {
  chatSeenRequestSchema,
  scheduleCreateRequestSchema,
  scheduleListRequestSchema,
  schedulePauseRequestSchema,
  scheduleRequestSchema,
  scheduleUpdateRequestSchema,
} from "@dream/protocol/schemas/schedules.js";
import { handleJsonRoute } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

/**
 * @param {import("hono").Hono} app
 * @param {{
 *   catalog: ReturnType<typeof import("../host/catalog.js").createHostCatalog>,
 *   schedules: ReturnType<typeof import("../host/schedules.js").createSchedules>,
 * }} services
 */
export const registerScheduleRoutes = (app, { catalog, schedules }) => {
  const route = (row, schema, handler) =>
    registerRoute(app, row, (c) => handleJsonRoute(c, schema, handler));
  route(HOST_ROUTES.schedules, scheduleListRequestSchema, (input) =>
    schedules.list(input),
  );
  route(HOST_ROUTES.createSchedule, scheduleCreateRequestSchema, (input) =>
    schedules.create(input),
  );
  route(HOST_ROUTES.updateSchedule, scheduleUpdateRequestSchema, (input) =>
    schedules.update(input),
  );
  route(HOST_ROUTES.pauseSchedule, schedulePauseRequestSchema, (input) =>
    schedules.pause(input),
  );
  route(HOST_ROUTES.deleteSchedule, scheduleRequestSchema, (input) =>
    schedules.remove(input),
  );
  route(HOST_ROUTES.startSchedule, scheduleRequestSchema, (input) =>
    schedules.startNow(input),
  );
  route(HOST_ROUTES.chatSeen, chatSeenRequestSchema, async ({ chatId }) => {
    await catalog.housekeepChat({ chatId, type: "seen" });
    return { ok: true };
  });
};
