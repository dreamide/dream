// The tools a Bot's turns get (GLOSSARY.md, Bot tools): its own memory,
// schedules, what its recent runs did, and a way to tell its user something. They join the turn's orchestration scope
// (delegation.js), so they are served the same way, over the scope's MCP
// endpoint or as Codex dynamic tools, live only while the turn runs, and
// are refused with its scope. Every tool works on the calling Bot alone: a
// schedule of another Bot reads as one that does not exist.
//
// A Bot may change and cancel only the schedules it made itself: a turn that
// read something hostile must not be able to rewrite what its user set up.
// Nor may a turn arrange more than it has itself: a schedule a Bot makes
// runs with no more permission than the turn that made or last changed it
// (its `permissionCeiling`).
//
// `notify_user` is the only way a Bot reaches its user unasked: a run that
// ends well raises no notification of its own (bot-notification-store.js).

import {
  BOT_SCHEDULE_KINDS,
  BOT_SCHEDULE_MAX_INTERVAL_MINUTES,
  BOT_SCHEDULE_MIN_INTERVAL_MINUTES,
  BOT_SCHEDULE_MISSED_POLICIES,
  BOT_SCHEDULE_PROMPT_MAX_LENGTH,
} from "@dream/protocol/bot-schedule-times.js";
import { z } from "zod";
import {
  BOT_MEMORY_SUMMARY_MAX_CHARS,
  BOT_MEMORY_TOPIC_MAX_BYTES,
  deleteBotMemoryTopic,
  listBotMemory,
  readBotMemoryTopic,
  writeBotMemoryTopic,
} from "../../host/bot-memory.js";
import {
  BOT_NOTIFICATION_BODY_MAX_LENGTH,
  BOT_NOTIFICATION_TITLE_MAX_LENGTH,
  BOT_NOTIFICATION_URGENCIES,
  BOT_NOTIFICATIONS_PER_HOUR,
} from "../../host/bot-notification-store.js";
import { capBotPermission } from "../../host/bot-permissions.js";

/** The most enabled schedules a Bot may have made itself at once. */
export const BOT_MADE_SCHEDULES_MAX = 10;

/** How many notifications one turn may send. */
export const BOT_TURN_NOTIFICATIONS_MAX = 3;

/** The tools' names, as the turn sees them. */
export const BOT_TOOL_NAMES = Object.freeze([
  "memory_delete",
  "memory_list",
  "memory_read",
  "memory_write",
  "notify_user",
  "recent_runs",
  "schedule_cancel",
  "schedule_create",
  "schedule_list",
  "schedule_update",
]);

const RUN_ANSWER_MAX_CHARS = 4000;

/** What a refused schedule means, for the agent that asked. */
const SCHEDULE_PROBLEMS = {
  "bot-made-limit": `You already have ${BOT_MADE_SCHEDULES_MAX} enabled schedules of your own, the most you may have. Cancel or disable one first.`,
  conflict: "The schedule changed since it was read. List it again and retry.",
  "in-the-past": "A one-off time must be in the future.",
  "invalid-cron":
    "The cron expression must have five fields (minute hour day month weekday).",
  "invalid-interval": `An interval is whole minutes, from ${BOT_SCHEDULE_MIN_INTERVAL_MINUTES} to ${BOT_SCHEDULE_MAX_INTERVAL_MINUTES}.`,
  "invalid-kind": `The kind must be one of: ${BOT_SCHEDULE_KINDS.join(", ")}.`,
  "invalid-missed-policy": `missedPolicy must be one of: ${BOT_SCHEDULE_MISSED_POLICIES.join(", ")}.`,
  "invalid-prompt": `The prompt must be 1 to ${BOT_SCHEDULE_PROMPT_MAX_LENGTH} characters.`,
  "invalid-time":
    "A one-off time must be an ISO 8601 date and time with an offset, such as 2026-12-24T09:00:00+01:00.",
  "invalid-timezone":
    "The timezone must be an IANA name, such as Europe/Paris.",
  "too-frequent": `A schedule may run at most once every ${BOT_SCHEDULE_MIN_INTERVAL_MINUTES} minutes.`,
};

/** The message for a refused schedule change, or null for another error. */
const scheduleProblem = (error) =>
  error && typeof error === "object" && "code" in error
    ? (SCHEDULE_PROBLEMS[/** @type {string} */ (error.code)] ??
      `The schedule was refused (${String(error.code)}).`)
    : null;

const scheduleFields = {
  kind: z
    .enum(/** @type {[string, ...string[]]} */ ([...BOT_SCHEDULE_KINDS]))
    .describe(
      "once: a single time. interval: every N minutes. cron: a five-field cron expression.",
    ),
  spec: z
    .string()
    .min(1)
    .describe(
      `once: an ISO 8601 time with an offset (2026-12-24T09:00:00+01:00). interval: whole minutes, at least ${BOT_SCHEDULE_MIN_INTERVAL_MINUTES}. cron: five fields, for example "0 8 * * 1-5".`,
    ),
  timezone: z
    .string()
    .min(1)
    .describe(
      "IANA timezone the times are read in, such as Europe/Paris. Defaults to the host's.",
    ),
  prompt: z
    .string()
    .min(1)
    .max(BOT_SCHEDULE_PROMPT_MAX_LENGTH)
    .describe(
      "What the run should do: the instruction each run starts from. Write it for a run that knows nothing of this conversation.",
    ),
  missedPolicy: z
    .enum(
      /** @type {[string, ...string[]]} */ ([...BOT_SCHEDULE_MISSED_POLICIES]),
    )
    .describe(
      "If the host was down at its time: run-once runs it once when the host is back; skip records the miss.",
    ),
};

const scheduleOf = (schedule) => ({
  id: schedule.id,
  kind: schedule.kind,
  spec: schedule.spec,
  timezone: schedule.timezone,
  prompt: schedule.prompt,
  missedPolicy: schedule.missedPolicy,
  enabled: schedule.enabled,
  permissionCeiling: schedule.permissionCeiling ?? null,
  nextRunAt: schedule.nextRunAt,
  createdBy: schedule.createdBy,
  updatedAt: schedule.updatedAt,
});

const hostTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * @param {{
 *   catalog: any,
 *   schedules: { create: Function, update: Function, remove: Function },
 *   timezone?: () => string,
 * }} options
 *   `catalog.bots.writeBotNotifications` sends what `notify_user` says.
 */
export function createBotTools({
  catalog,
  schedules,
  timezone = hostTimezone,
}) {
  const botStore = catalog.bots;
  // Serialize memory mutations per Bot so concurrent writes in one turn
  // cannot clobber each other's updates to `memory/MEMORY.md`.
  const memoryQueues = new Map();
  const serializeMemory = (botId, task) => {
    const previous = memoryQueues.get(botId) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.then(
      () => {},
      () => {},
    );
    memoryQueues.set(botId, settled);
    void settled.then(() => {
      if (memoryQueues.get(botId) === settled) memoryQueues.delete(botId);
    });
    return next;
  };

  return {
    /**
     * The tools for one turn of `bot`, as name to definition. Each handler
     * throws an Error whose message the agent reads. `active` throws once
     * the turn has ended; it is checked again just before each change.
     * `permissionMode`: what the turn asked for, capped here at the Bot's
     * limit. `botRunId`: the Bot run this turn is, if it is one; `chatId`:
     * the turn's chat, which a notification opens.
     * @param {{ bot: { id: string, projectId?: string, permissionLimit?: string },
     *   active: () => void, permissionMode?: string,
     *   botRunId?: string | null, chatId?: string | null }} context
     */
    forTurn({ bot, active, permissionMode, botRunId = null, chatId = null }) {
      let notificationsSent = 0;
      const turnPermission = capBotPermission(
        permissionMode,
        bot.permissionLimit,
      );
      const botHome = async () => {
        const folder = bot.projectId
          ? await catalog.resolveProjectPath({ projectId: bot.projectId })
          : null;
        if (!folder) throw new Error("The bot's home is missing.");
        return folder;
      };
      /** The Bot's own schedule `id`; another Bot's reads as missing. */
      const ownSchedule = async (id) => {
        const schedule = await botStore.getBotSchedule(id);
        if (!schedule || schedule.botId !== bot.id)
          throw new Error("Schedule not found.");
        return schedule;
      };
      /** One it made itself: the user's schedules are the user's. */
      const madeSchedule = async (id) => {
        const schedule = await ownSchedule(id);
        if (schedule.createdBy !== "bot")
          throw new Error(
            "This schedule was set up by the user; only the user can change or cancel it. Say in your answer what you would change.",
          );
        return schedule;
      };
      const refusing = async (write) => {
        try {
          return await write();
        } catch (error) {
          const problem = scheduleProblem(error);
          throw problem ? new Error(problem) : error;
        }
      };

      return {
        memory_list: {
          description:
            "List your saved memory topics and read your current memory index (memory/MEMORY.md).",
          inputSchema: z.object({}),
          handler: async () => listBotMemory(await botHome()),
        },
        memory_read: {
          description:
            "Read a saved memory topic file from memory/ when its entry in memory/MEMORY.md bears on the request.",
          inputSchema: z.object({
            topic: z
              .string()
              .min(1)
              .describe(
                'Topic name without .md, such as "preferences" or "projects/dream".',
              ),
          }),
          handler: async ({ topic }) =>
            readBotMemoryTopic(await botHome(), topic),
        },
        memory_write: {
          description:
            "Save or update a durable memory topic for future conversations (user preferences, corrections, facts about their work, decisions, ongoing projects). Writes memory/<topic>.md and keeps its one-line entry in memory/MEMORY.md updated automatically. Do not save details that only matter in the current conversation.",
          inputSchema: z.object({
            topic: z
              .string()
              .min(1)
              .max(100)
              .describe(
                'Short topic name, such as "preferences" or "projects/dream". Use letters, digits, hyphens, underscores, and "/" for subfolders.',
              ),
            summary: z
              .string()
              .trim()
              .min(1)
              .max(BOT_MEMORY_SUMMARY_MAX_CHARS)
              .describe(
                "One-line summary kept in memory/MEMORY.md so you know when to read this topic later.",
              ),
            content: z
              .string()
              .max(BOT_MEMORY_TOPIC_MAX_BYTES)
              .describe(
                "Full Markdown notes for this topic. Replaces the existing topic file.",
              ),
          }),
          handler: async ({ topic, summary, content }) =>
            serializeMemory(bot.id, async () => {
              active();
              const folder = await botHome();
              active();
              return writeBotMemoryTopic(folder, { content, summary, topic });
            }),
        },
        memory_delete: {
          description:
            "Delete an obsolete memory topic file and remove its entry from memory/MEMORY.md.",
          inputSchema: z.object({
            topic: z
              .string()
              .min(1)
              .describe('Topic name to remove, such as "old-project".'),
          }),
          handler: async ({ topic }) =>
            serializeMemory(bot.id, async () => {
              active();
              const folder = await botHome();
              active();
              return deleteBotMemoryTopic(folder, topic);
            }),
        },
        schedule_list: {
          description:
            "List your schedules: the ones the user set up and the ones you made (createdBy).",
          inputSchema: z.object({}),
          handler: async () => ({
            schedules: (await botStore.listBotSchedules(bot.id)).map(
              scheduleOf,
            ),
          }),
        },
        schedule_create: {
          description: `Make a schedule of your own: each time it comes round, a run of yours starts from its prompt. Use it to follow up later or check something regularly. You may have ${BOT_MADE_SCHEDULES_MAX} enabled schedules of your own at a time.`,
          inputSchema: z.object({
            ...scheduleFields,
            timezone: scheduleFields.timezone.optional(),
            missedPolicy: scheduleFields.missedPolicy.optional(),
          }),
          handler: async (input) => {
            active();
            const { schedule } = await refusing(() =>
              schedules.create(
                {
                  ...input,
                  botId: bot.id,
                  createdBy: "bot",
                  permissionCeiling: turnPermission,
                  timezone: input.timezone ?? timezone(),
                },
                { botMadeLimit: BOT_MADE_SCHEDULES_MAX },
              ),
            );
            return { schedule: scheduleOf(schedule) };
          },
        },
        schedule_update: {
          description:
            "Change a schedule you made: its time, prompt or missed policy, or turn it off or on (enabled). Only the fields you give change.",
          inputSchema: z.object({
            id: z.string().min(1),
            ...Object.fromEntries(
              Object.entries(scheduleFields).map(([name, field]) => [
                name,
                field.optional(),
              ]),
            ),
            enabled: z.boolean().optional(),
          }),
          handler: async ({ id, ...fields }) => {
            const schedule = await madeSchedule(id);
            const changed = Object.fromEntries(
              Object.entries(fields).filter(([, value]) => value !== undefined),
            );
            active();
            const result = await refusing(() =>
              schedules.update(
                {
                  ...changed,
                  expectedUpdatedAt: schedule.updatedAt,
                  id,
                  // Changed by a turn with less: its runs get no more.
                  permissionCeiling: schedule.permissionCeiling
                    ? capBotPermission(
                        turnPermission,
                        schedule.permissionCeiling,
                      )
                    : turnPermission,
                },
                { botMadeLimit: BOT_MADE_SCHEDULES_MAX },
              ),
            );
            return { schedule: scheduleOf(result.schedule) };
          },
        },
        schedule_cancel: {
          description:
            "Remove a schedule you made, for good. Runs it already started are kept.",
          inputSchema: z.object({ id: z.string().min(1) }),
          handler: async ({ id }) => {
            await madeSchedule(id);
            active();
            await refusing(() => schedules.remove({ id }));
            return { cancelled: id };
          },
        },
        notify_user: {
          description: `Tell your user something now: it reaches them as a notification and stays in your inbox until they read it. Nothing else you do notifies them, so use it when a run found something they should know or act on, and not to say that a run went as usual. At most ${BOT_TURN_NOTIFICATIONS_MAX} per turn and ${BOT_NOTIFICATIONS_PER_HOUR} an hour.`,
          inputSchema: z.object({
            title: z
              .string()
              .trim()
              .min(1)
              .max(BOT_NOTIFICATION_TITLE_MAX_LENGTH)
              .describe("A short headline, read on its own."),
            body: z
              .string()
              .max(BOT_NOTIFICATION_BODY_MAX_LENGTH)
              .default("")
              .describe("The details, in plain text."),
            urgency: z
              .enum(
                /** @type {[string, ...string[]]} */ ([
                  ...BOT_NOTIFICATION_URGENCIES,
                ]),
              )
              .default("normal")
              .describe(
                "low: inbox only, no pop-up. normal: a notification. high: needs their attention soon.",
              ),
          }),
          handler: async ({ title, body, urgency }) => {
            if (notificationsSent >= BOT_TURN_NOTIFICATIONS_MAX)
              throw new Error(
                `You already sent ${BOT_TURN_NOTIFICATIONS_MAX} notifications this turn. Put the rest in your answer.`,
              );
            active();
            // Taken before the write, so calls at once share the cap.
            notificationsSent += 1;
            let sent = false;
            try {
              const result = await botStore.writeBotNotifications({
                body,
                botId: bot.id,
                chatId,
                runId: botRunId,
                title,
                type: "create",
                urgency,
              });
              if (result.refused === "rate-limit")
                throw new Error(
                  `You sent ${BOT_NOTIFICATIONS_PER_HOUR} notifications in the last hour, the most allowed. Put this in your answer instead.`,
                );
              if (!result.notification) throw new Error("The bot is gone.");
              sent = true;
              return { sent: result.notification.id };
            } finally {
              if (!sent) notificationsSent -= 1;
            }
          },
        },
        recent_runs: {
          description:
            "Your most recent runs, newest first: their schedule, status and the end of their last answer, so you can tell what earlier runs did.",
          inputSchema: z.object({
            limit: z.number().int().min(1).max(20).default(5),
          }),
          handler: async ({ limit }) => {
            const runs = (await botStore.listBotRuns(bot.id))
              .toSorted((a, b) => b.firedAt.localeCompare(a.firedAt))
              .slice(0, limit);
            return {
              runs: await Promise.all(
                runs.map(async (run) => {
                  // A run chat moved out of this Bot's project is no longer
                  // its to read.
                  const own =
                    run.chatId &&
                    (await botStore.getBotByChat(run.chatId))?.id === bot.id;
                  const page = own
                    ? await catalog.transcriptPage({
                        chatId: run.chatId,
                        limit: 40,
                      })
                    : null;
                  const text =
                    page?.messages
                      .findLast((message) => message.role === "assistant")
                      ?.parts.filter((part) => part.type === "text")
                      .map((part) => part.text)
                      .join("\n") ?? "";
                  return {
                    id: run.id,
                    scheduleId: run.scheduleId,
                    title: own ? run.title : null,
                    status: run.status,
                    reason: run.reason ?? null,
                    firedAt: run.firedAt,
                    finishedAt: run.finishedAt ?? null,
                    answer: text.slice(-RUN_ANSWER_MAX_CHARS),
                    truncated: text.length > RUN_ANSWER_MAX_CHARS,
                  };
                }),
              ),
            };
          },
        },
      };
    },
  };
}
