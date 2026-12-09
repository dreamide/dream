// The bot scheduler (GLOSSARY.md, Bot schedule): runs each Bot schedule at
// its times, on the Host, with nobody watching. Firing an occurrence is one
// catalog write (bot-schedule-store.js); the run it starts is an ordinary
// Chat run in a run chat of the Bot, dispatched by the run scheduler.
//
// One timer waits for the earliest next time, and never longer than a
// minute, so a sleep or a clock change is noticed. A time found more than
// five minutes late, at start or after a sleep, was missed: a `run-once`
// schedule runs once for it, a `skip` schedule records it as missed; either
// way the schedule moves on to its next time after now, so a backlog is
// never replayed. A time found less late runs as usual.
//
// After each run a Bot's history is trimmed (bot-schedule-store.js,
// writeBotRuns): its old runs go with their run chats, and their
// checkpoints are removed here, on the Host, since no window may be open.
import { randomUUID } from "node:crypto";
import {
  checkBotSchedule,
  nextBotScheduleRun,
} from "@dream/protocol/bot-schedule-times.js";
import { BotNotFoundError } from "./bots.js";

/** How many runs may start in an hour, per Bot and per schedule. */
export const BOT_SCHEDULE_LIMITS = Object.freeze({
  perBotPerHour: 30,
  perSchedulePerHour: 12,
});

/** How many runs of each schedule are kept, besides pinned ones. */
export const BOT_RUNS_KEPT_PER_SCHEDULE = 20;

/** The longest the timer waits before it looks again. */
export const BOT_SCHEDULER_RECHECK_MS = 60_000;

/** How long the timer waits after a firing failed, before trying again. */
export const BOT_SCHEDULER_RETRY_MS = 30_000;

/** How late a time may be found and still count as on time. */
export const BOT_SCHEDULE_MISSED_AFTER_MS = 5 * 60_000;

/** Thrown for a run that does not exist; routes answer 404. */
export class BotRunNotFoundError extends Error {
  constructor() {
    super("Run not found.");
    this.name = "BotRunNotFoundError";
  }
}

/** Thrown for a schedule that does not exist; routes answer 404. */
export class BotScheduleNotFoundError extends Error {
  constructor() {
    super("Schedule not found.");
    this.name = "BotScheduleNotFoundError";
  }
}

/** Thrown for a schedule that cannot be saved; `code` says why. */
export class BotScheduleInvalidError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.name = "BotScheduleInvalidError";
    this.code = code;
  }
}

/**
 * Thrown when a change or a run is refused for the schedule's state: it
 * changed since it was read (`conflict`), Run now found its previous run
 * going (`overlap`) or a limit reached (`bot-limit`, `schedule-limit`), or
 * a Bot has as many schedules of its own as it may (`bot-made-limit`).
 */
export class BotScheduleRefusedError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.name = "BotScheduleRefusedError";
    this.code = code;
  }
}

const systemClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const timer = setTimeout(callback, ms);
    timer.unref?.();
    return timer;
  },
  clearTimeout: (timer) => clearTimeout(timer),
};

/**
 * @param {{
 *   catalog: ReturnType<typeof import("./catalog.js").createHostCatalog>,
 *   runs: { initialize: () => Promise<unknown>,
 *     dispatch: (chatId: string) => void,
 *     control: (input: { chatId: string, action: string }) => Promise<unknown> },
 *   clock?: { now: () => number, setTimeout: (callback: () => void, ms: number) => unknown,
 *     clearTimeout: (timer: unknown) => void },
 *   limits?: { perBotPerHour?: number, perSchedulePerHour?: number },
 *   keepRuns?: number,
 *   deleteCheckpoints?: (input: { chatId: string, projectPath: string })
 *     => Promise<unknown>,
 *   createId?: () => string,
 * }} options
 *   `keepRuns`: runs kept per schedule. `deleteCheckpoints`: removes a
 *   removed run chat's checkpoints.
 */
export function createBotScheduler({
  catalog,
  runs,
  clock = systemClock,
  limits = BOT_SCHEDULE_LIMITS,
  keepRuns = BOT_RUNS_KEPT_PER_SCHEDULE,
  deleteCheckpoints = async () => {},
  createId = randomUUID,
}) {
  const botStore = catalog.bots;
  let timer = null;
  // Each arming takes a number; only the latest may set the timer, so two
  // armings at once never leave two timers.
  let generation = 0;
  let closed = false;
  let ticking = null;
  // Whether any schedule will run, as of the last look: a host that owns
  // one does not shut itself down for being idle.
  let upcoming = false;
  const now = () => new Date(clock.now());
  const newIds = () => ({
    botRunId: createId(),
    chatId: createId(),
    runId: createId(),
  });

  const setTimer = (mine, wait) => {
    if (closed || mine !== generation) return;
    if (timer !== null) clock.clearTimeout(timer);
    timer = clock.setTimeout(() => {
      timer = null;
      void tick();
    }, wait);
  };

  /** Waits for the earliest next time; `atLeast` after a failure. */
  const arm = async ({ atLeast = 0 } = {}) => {
    const mine = ++generation;
    let wait = BOT_SCHEDULER_RECHECK_MS;
    try {
      const next = await botStore.nextBotScheduleTime();
      // A later arming read after this one: its answer stands.
      if (mine !== generation) return;
      upcoming = next !== null;
      if (next !== null) {
        wait = Math.min(
          BOT_SCHEDULER_RECHECK_MS,
          Math.max(atLeast, Date.parse(next) - clock.now()),
        );
      }
    } catch (error) {
      console.warn("[bots] Unable to read the next schedule time.", error);
    }
    setTimer(mine, wait);
  };

  // Checkpoint removals run one after another, off the firing path, so a
  // slow or failing Git never holds up the next run. Refs a failure leaves
  // go with the Bot's checkpoints when it is removed.
  let cleaning = Promise.resolve();
  const removeCheckpoints = (projectPath, chatIds) => {
    cleaning = cleaning.then(async () => {
      for (const chatId of chatIds) {
        if (closed) return;
        await deleteCheckpoints({ chatId, projectPath }).catch((error) => {
          console.warn("[bots] Unable to remove a run's checkpoints.", error);
        });
      }
    });
    return cleaning;
  };

  /** Trims a Bot's history after a run; a failure only waits for the next. */
  const prune = async (botId) => {
    try {
      const { projectPath, removedChatIds } = await botStore.writeBotRuns({
        botId,
        keep: keepRuns,
        now: now().toISOString(),
        type: "prune",
      });
      if (projectPath && removedChatIds.length > 0) {
        void removeCheckpoints(projectPath, removedChatIds);
      }
    } catch (error) {
      console.warn("[bots] Unable to trim a Bot's runs.", error);
    }
  };

  const fire = async (schedule, at) => {
    const occurrence = schedule.nextRunAt;
    const late =
      at.getTime() - Date.parse(occurrence) > BOT_SCHEDULE_MISSED_AFTER_MS;
    const next = nextBotScheduleRun(schedule, at);
    const result = await botStore.writeBotSchedule({
      expectedUpdatedAt: schedule.updatedAt,
      id: schedule.id,
      ids: newIds(),
      limits,
      missed: late && schedule.missedPolicy === "skip",
      nextRunAt: next ? next.toISOString() : null,
      now: at.toISOString(),
      occurrence,
      type: "fire",
    });
    if (result.status === "started") runs.dispatch(result.chat.id);
    if (result.run) await prune(schedule.botId);
    return result;
  };

  /** Fires every due schedule, one at a time, then waits for the next. */
  const tick = () =>
    (ticking ??= (async () => {
      let failed = false;
      try {
        const at = now();
        for (const schedule of await botStore.dueBotSchedules(
          at.toISOString(),
        )) {
          if (closed) return;
          await fire(schedule, at).catch((error) => {
            failed = true;
            console.warn("[bots] Unable to run a schedule.", error);
          });
        }
      } catch (error) {
        failed = true;
        console.warn("[bots] Unable to read due schedules.", error);
      } finally {
        ticking = null;
        // A firing that keeps failing is tried again, not in a tight loop.
        if (!closed)
          await arm({ atLeast: failed ? BOT_SCHEDULER_RETRY_MS : 0 });
      }
    })());

  /** A write's answer, or the error its refusal is. */
  const answered = (result) => {
    if (result.status === "gone") throw new BotScheduleNotFoundError();
    if (result.status === "invalid")
      throw new BotScheduleInvalidError(result.code);
    if (result.status === "conflict")
      throw new BotScheduleRefusedError("conflict");
    if (result.status === "refused")
      throw new BotScheduleRefusedError(result.reason);
    return result;
  };

  // A change to the schedules can move the earliest time.
  const changed = async (value) => {
    if (!closed) await arm();
    return value;
  };

  return {
    /**
     * Starts the scheduler, after run recovery (which pauses every queue):
     * a Bot run that was queued and never started goes on, and schedules
     * due while the Host was down are run or recorded as missed.
     */
    async start() {
      await runs.initialize();
      for (const { chatId } of await botStore.queuedBotRuns()) {
        await runs.control({ action: "resume", chatId }).catch((error) => {
          console.warn("[bots] Unable to resume a queued run.", error);
        });
      }
      await tick();
    },

    /** Fires what is due now; for tests and a clock that jumped. */
    tick,

    /** Whether any schedule on this host will run (as last looked). */
    hasUpcoming: () => upcoming && !closed,

    /** How many schedules will run, and the earliest next time. */
    summary: () => botStore.botScheduleSummary(),

    /** Settles once the checkpoint removals started so far are done. */
    cleaned: () => cleaning,

    list: async ({ botId }) => ({
      schedules: await botStore.listBotSchedules(botId),
    }),

    runs: async ({ botId }) => ({ runs: await botStore.listBotRuns(botId) }),

    /**
     * @param {{ botId: string, kind: string, spec: string, timezone: string,
     *   prompt: string, missedPolicy?: string, enabled?: boolean,
     *   createdBy?: "user" | "bot", permissionCeiling?: string | null }} input
     * @param {{ origin?: string | null, botMadeLimit?: number }} [options]
     *   `botMadeLimit`: refuses (`bot-made-limit`) a schedule a Bot makes
     *   once it has that many enabled.
     */
    async create(input, { origin = null, botMadeLimit } = {}) {
      const bot = await botStore.getBot(input.botId);
      if (!bot) throw new BotNotFoundError();
      const at = now();
      const schedule = {
        botId: bot.id,
        createdAt: at.toISOString(),
        createdBy: input.createdBy ?? "user",
        enabled: input.enabled ?? true,
        id: createId(),
        kind: input.kind,
        missedPolicy: input.missedPolicy ?? "run-once",
        permissionCeiling: input.permissionCeiling ?? null,
        prompt: String(input.prompt ?? "").trim(),
        spec: String(input.spec ?? "").trim(),
        timezone: String(input.timezone ?? "").trim(),
      };
      const code = checkBotSchedule(schedule, { now: at });
      if (code) throw new BotScheduleInvalidError(code);
      const next = schedule.enabled ? nextBotScheduleRun(schedule, at) : null;
      const result = answered(
        await botStore.writeBotSchedule(
          {
            botMadeLimit,
            now: schedule.createdAt,
            schedule: {
              ...schedule,
              nextRunAt: next ? next.toISOString() : null,
            },
            type: "create",
          },
          { origin },
        ),
      );
      return changed({ schedule: result.schedule });
    },

    /**
     * Changes a schedule. The write merges `fields` with the schedule as it
     * is then, checks the result and sets its next time;
     * `expectedUpdatedAt`, when given, refuses a schedule changed since.
     * @param {{ id: string, expectedUpdatedAt?: string,
     *   [field: string]: any }} input
     * @param {{ origin?: string | null, botMadeLimit?: number }} [options]
     *   `botMadeLimit`: refuses enabling a schedule a Bot made once it has
     *   that many enabled.
     */
    async update(
      { id, expectedUpdatedAt, ...fields },
      { origin = null, botMadeLimit } = {},
    ) {
      const result = answered(
        await botStore.writeBotSchedule(
          {
            botMadeLimit,
            expectedUpdatedAt,
            fields,
            id,
            now: now().toISOString(),
            type: "update",
          },
          { origin },
        ),
      );
      return changed({ schedule: result.schedule });
    },

    async remove({ id }, { origin = null } = {}) {
      answered(
        await botStore.writeBotSchedule({ id, type: "remove" }, { origin }),
      );
      return changed({ removed: true });
    },

    /** Runs a schedule now, outside its times, within its limits. */
    async runNow({ id }, { origin = null } = {}) {
      const result = answered(
        await botStore.writeBotSchedule(
          {
            id,
            ids: newIds(),
            limits,
            now: now().toISOString(),
            type: "run-now",
          },
          { origin },
        ),
      );
      runs.dispatch(result.chat.id);
      await prune(result.botId);
      return { chatId: result.chat.id, run: result.run };
    },

    /** Pins a run, so it is kept however many come after it. */
    async pin({ id, pinned }, { origin = null } = {}) {
      const result = await botStore.writeBotRuns(
        { id, pinned, type: "pin" },
        { origin },
      );
      if (result.status === "gone") throw new BotRunNotFoundError();
      return { run: result.run };
    },

    close() {
      closed = true;
      generation += 1;
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
    },
  };
}
