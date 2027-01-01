// The Host's schedules (GLOSSARY.md, Schedule): keeps them, and at each
// one's times starts a new chat in its Project and sends its prompt there,
// with nobody watching. The chat is an ordinary one from then on.
//
// One timer waits for the earliest next time, and never longer than a
// minute, so a sleep or a clock change is noticed. A time found late starts
// one chat, marked so, and the schedule moves on to its next time after now:
// a backlog is never replayed.
import { randomUUID } from "node:crypto";
import { createChatConfig } from "@dream/protocol/catalog-entries.js";
import { BOT_KIND, projectKindOf } from "@dream/protocol/project-kinds.js";
import {
  scheduleName,
  validateSchedule,
} from "@dream/protocol/schedule-times.js";
import { RouteError } from "../api/shared/json-route.js";

/** The longest the timer waits before it looks again. */
export const SCHEDULE_RECHECK_MS = 60_000;

/** How long the timer waits after starting a chat failed. */
export const SCHEDULE_RETRY_MS = 30_000;

/** How late a time may be found and still count as on time. */
export const SCHEDULE_LATE_MS = 5 * 60_000;

const systemClock = {
  clearTimeout: (timer) => clearTimeout(timer),
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms).unref(),
};

/**
 * @param {{
 *   catalog: ReturnType<typeof import("./catalog.js").createHostCatalog>,
 *   runConfig: { resolve: (request: Record<string, any>) => Promise<any> },
 *   scheduler: {
 *     dispatch: (chatId: string) => void,
 *     control: (input: { chatId: string, action: string }) => Promise<unknown>,
 *   },
 *   clock?: { now: () => number,
 *     setTimeout: (callback: () => void, ms: number) => any,
 *     clearTimeout: (timer: any) => void },
 * }} options
 */
export function createSchedules({
  catalog,
  runConfig,
  scheduler,
  clock = systemClock,
}) {
  const { bus } = catalog;
  let closed = false;
  let timer = null;
  // Only the latest arming may set the timer, so two never leave two timers.
  let generation = 0;
  let ticking = null;
  let upcoming = 0;
  const now = () => new Date(clock.now()).toISOString();

  const list = async (projectId) => {
    await bus.settled();
    return { schedules: await bus.read("schedules", { projectId }) };
  };

  /** Waits for the earliest next time, but at least `atLeast`. */
  const arm = async (atLeast = 0) => {
    const mine = ++generation;
    let wait = SCHEDULE_RECHECK_MS;
    try {
      await bus.settled();
      const { next, count } = await bus.read("schedule-summary");
      if (mine !== generation) return;
      upcoming = count;
      if (next !== null)
        wait = Math.min(
          wait,
          Math.max(atLeast, Date.parse(next) - clock.now()),
        );
    } catch (error) {
      console.warn("[schedules] Unable to read the next time.", error);
    }
    if (closed || mine !== generation) return;
    clock.clearTimeout(timer);
    timer = clock.setTimeout(() => void tick(), wait);
  };

  const write = async (operation) => {
    const result = await bus.write("schedules", { now: now(), ...operation });
    if (result.status === "gone")
      throw new RouteError("Schedule not found.", 404);
    if (result.status === "past")
      throw new RouteError("Choose a time that is still to come.", 409);
    if (!result.projectId) return result;
    if (result.status === "started") {
      bus.publish({
        chats: [result.chat],
        kind: "changes",
        origin: "host",
        projects: [],
        removedChatIds: [],
        removedProjectIds: [],
      });
      bus.publish({
        chatId: result.chat.id,
        chatIds: result.chatIds,
        kind: "queue",
        origin: "host",
      });
    }
    bus.publish({
      kind: "schedules",
      origin: "host",
      projectId: result.projectId,
    });
    if (result.status === "started") scheduler.dispatch(result.chat.id);
    return result;
  };

  /** A change to the schedules, which can move the earliest time. */
  const change = async (operation) => {
    const { projectId } = await write(operation);
    if (!closed) await arm();
    return list(projectId);
  };

  /** The chat `schedule` starts now, and its prompt as that chat's message. */
  const prepareChat = async (schedule, at) => {
    const project = await catalog.getProject(schedule.projectId);
    if (!project) throw new RouteError("Bot not found.", 404);
    const { projectId: _projectId, ...settled } = await runConfig.resolve({
      model: schedule.model,
      modelSpeed: schedule.modelSpeed,
      permissionMode: schedule.permissionMode,
      projectId: schedule.projectId,
      provider: schedule.provider,
      reasoningEffort: schedule.reasoningEffort,
    });
    const chat = {
      ...createChatConfig(project, {
        model: settled.model,
        modelSpeed: settled.modelSpeed,
        permissionMode: settled.permissionMode,
        provider: settled.provider,
        reasoningEffort: settled.reasoningEffort,
        title: scheduleName(schedule.prompt),
      }),
      createdAt: at,
      updatedAt: at,
    };
    return {
      chat,
      run: {
        chatId: chat.id,
        id: randomUUID(),
        request: {
          ...settled,
          chatPrompt: chat.chatPrompt ?? "",
          message: {
            id: randomUUID(),
            metadata: {
              createdAt: at,
              model: settled.model,
              modelSpeed: settled.modelSpeed,
              projectReferences: schedule.references,
              ...(settled.reasoningEffort
                ? { reasoningEffort: settled.reasoningEffort }
                : {}),
              ...(schedule.skills.length > 0
                ? { skillMentions: schedule.skills }
                : {}),
            },
            parts: [{ text: schedule.prompt, type: "text" }],
            role: "user",
          },
          projectId: schedule.projectId,
          projectReferences: schedule.references,
        },
      },
    };
  };

  const startDue = async (schedule) => {
    const at = now();
    await write({
      ...(await prepareChat(schedule, at)),
      id: schedule.id,
      late: Date.parse(at) - Date.parse(schedule.nextAt) > SCHEDULE_LATE_MS,
      now: at,
      occurrence: schedule.nextAt,
      type: "due",
      updatedAt: schedule.updatedAt,
    });
  };

  /** Starts what is due, one at a time, then waits for the next time. */
  const tick = () =>
    (ticking ??= (async () => {
      let failed = false;
      try {
        await bus.settled();
        for (const schedule of await bus.read("due-schedules", {
          now: now(),
        })) {
          if (closed) return;
          await startDue(schedule).catch((error) => {
            // Deleted since it was read: nothing is due any more.
            if (error instanceof RouteError) return;
            failed = true;
            console.warn("[schedules] Unable to start a chat.", error);
          });
        }
      } catch (error) {
        failed = true;
        console.warn("[schedules] Unable to read what is due.", error);
      } finally {
        ticking = null;
        if (!closed) await arm(failed ? SCHEDULE_RETRY_MS : 0);
      }
    })());

  const checked = (fields) => {
    const code = validateSchedule(fields, { now: new Date(clock.now()) });
    if (code)
      throw new RouteError(
        code === "too-frequent"
          ? "Leave at least five minutes between chats."
          : code === "in-the-past"
            ? "Choose a time that is still to come."
            : "That time is not valid.",
        400,
      );
    return fields;
  };

  return {
    /**
     * After run recovery, which holds every queue: a chat whose prompt was
     * never sent goes on, and what came due while the Host was down starts.
     */
    async start() {
      for (const chatId of await bus.read("unsent-schedule-chats"))
        await scheduler.control({ action: "resume", chatId });
      await tick();
    },

    /** Starts what is due now; for tests. */
    tick,

    /** Whether a time is still to come: the Host stays up for it. */
    hasUpcoming: () => upcoming > 0 && !closed,
    upcomingCount: () => (closed ? 0 : upcoming),

    list: ({ projectId }) => list(projectId),

    async create({ projectId, ...fields }) {
      const project = await catalog.getProject(projectId);
      if (!project) throw new RouteError("Bot not found.", 404);
      if (projectKindOf(project.standalone) !== BOT_KIND)
        throw new RouteError("Only a bot can have schedules.", 400);
      return change({
        fields: checked(fields),
        id: randomUUID(),
        projectId,
        type: "create",
      });
    },

    update: async ({ id, ...fields }) =>
      change({ fields: checked(fields), id, type: "update" }),

    pause: ({ id, paused }) => change({ id, paused, type: "pause" }),

    remove: ({ id }) => change({ id, type: "remove" }),

    /** Starts a chat of the schedule now, whatever its times. */
    async startNow({ id }) {
      const schedule = await bus.read("schedule", { id });
      if (!schedule) throw new RouteError("Schedule not found.", 404);
      const at = now();
      const { chat } = await write({
        ...(await prepareChat(schedule, at)),
        id,
        now: at,
        type: "start",
      });
      return { chatId: chat.id };
    },

    async close() {
      closed = true;
      generation += 1;
      clock.clearTimeout(timer);
      await ticking;
    },
  };
}
