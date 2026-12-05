// Durable Bot schedules and runs (GLOSSARY.md, Bot schedule). Every write
// runs on the one catalog writer (state-writes.js). Firing a schedule is one
// write: its occurrence is claimed, its run chat made, its Chat run queued
// and its next time set, all or nothing.
import {
  checkBotSchedule,
  nextBotScheduleRun,
} from "../shared/bot-schedule-times.js";
import { normalizeModelSpeed } from "../shared/model-selection.js";
import { chatToRow } from "../shared/persisted-state-codec.js";
import { capBotPermission } from "./bot-permissions.js";
import { loadChat } from "./catalog-store.js";
import { mutateRunQueue } from "./run-store.js";

const live = "'queued', 'running', 'waiting'";

const parseJson = (value, fallback) => {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

/** A `bot_schedules` row as clients see it. */
export const scheduleFromRow = (row) => ({
  id: row.id,
  botId: row.bot_id,
  kind: row.kind,
  spec: row.spec,
  timezone: row.timezone,
  prompt: row.prompt,
  enabled: row.enabled === 1,
  nextRunAt: row.next_run_at ?? null,
  lastRunAt: row.last_run_at ?? null,
  missedPolicy: row.missed_policy,
  createdBy: row.created_by,
  permissionCeiling: row.permission_ceiling ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * A `bot_runs` row as clients see it. While its Chat run is live it shows
 * that run's status; once the turn ended, the outcome recorded then (the
 * run store writes it), which a later follow-up in the run chat does not
 * change. A run that never started shows its Chat run's state, or
 * `cancelled` once that is gone.
 */
export const botRunFromRow = (row) => {
  const live = LIVE_RUN.includes(row.run_status);
  const status = live
    ? row.run_status
    : row.status !== "queued"
      ? row.status
      : (row.run_status ?? "cancelled");
  return {
    id: row.id,
    botId: row.bot_id,
    scheduleId: row.schedule_id ?? null,
    chatId: row.chat_id ?? null,
    runId: row.run_id ?? null,
    trigger: row.trigger,
    scheduledFor: row.scheduled_for ?? null,
    firedAt: row.fired_at,
    status,
    reason: live ? null : (row.reason ?? row.run_error ?? null),
    notified: row.notified === 1,
    pinned: row.pinned === 1,
    // What it was asked: its chat's title, or its schedule's prompt.
    title:
      row.chat_title ??
      (row.schedule_prompt == null ? null : runTitle(row.schedule_prompt)),
    finishedAt: live ? null : (row.finished_at ?? null),
  };
};

const LIVE_RUN = ["queued", "running", "waiting"];

const readScheduleRow = (database, id) =>
  database.prepare("SELECT * FROM bot_schedules WHERE id = ?").get(id);

/** A Bot's schedules, oldest first. */
export const readBotSchedules = (database, { botId }) =>
  database
    .prepare(
      "SELECT * FROM bot_schedules WHERE bot_id = ? ORDER BY created_at, id",
    )
    .all(botId)
    .map(scheduleFromRow);

/** One schedule, or null. */
export const readBotSchedule = (database, { id }) => {
  const row = readScheduleRow(database, id);
  return row ? scheduleFromRow(row) : null;
};

/** Enabled schedules whose next time is at or before `now`, earliest first. */
export const readDueBotSchedules = (database, { now }) =>
  database
    .prepare(
      "SELECT * FROM bot_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at, id",
    )
    .all(now)
    .map(scheduleFromRow);

/** The earliest next time of any enabled schedule, or null. */
export const readNextBotScheduleTime = (database) =>
  database
    .prepare(
      "SELECT MIN(next_run_at) AS next FROM bot_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL",
    )
    .get()?.next ?? null;

/**
 * How many schedules on this host will run, and the earliest next time:
 * what decides whether something must stay up for them.
 */
export const readBotScheduleSummary = (database) => {
  const row = database
    .prepare(
      "SELECT COUNT(*) AS enabled, MIN(next_run_at) AS next FROM bot_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL",
    )
    .get();
  return { enabled: row?.enabled ?? 0, nextRunAt: row?.next ?? null };
};

/** Runs of Bots whose Chat run is queued and never started. */
export const readQueuedBotRuns = (database) =>
  database
    .prepare(
      `SELECT br.chat_id AS chatId, br.run_id AS runId FROM bot_runs br
      JOIN chat_runs cr ON cr.id = br.run_id
      WHERE cr.status = 'queued' AND br.chat_id IS NOT NULL`,
    )
    .all();

const RUN_COLUMNS = `br.*, cr.status AS run_status, cr.error AS run_error,
  cr.updated_at AS run_updated_at, c.title AS chat_title,
  bs.prompt AS schedule_prompt
  FROM bot_runs br LEFT JOIN chat_runs cr ON cr.id = br.run_id
  LEFT JOIN chats c ON c.id = br.chat_id
  LEFT JOIN bot_schedules bs ON bs.id = br.schedule_id`;

/** A Bot's newest runs, and every pinned one, newest first. */
export const readBotRuns = (database, { botId, limit = 100 }) =>
  database
    .prepare(
      `SELECT ${RUN_COLUMNS} WHERE br.bot_id = ? AND (br.pinned = 1 OR br.id IN (
        SELECT id FROM bot_runs WHERE bot_id = ?
        ORDER BY fired_at DESC, id DESC LIMIT ?))
      ORDER BY br.fired_at DESC, br.id DESC`,
    )
    .all(botId, botId, limit)
    .map(botRunFromRow);

const readBotRun = (database, id) => {
  const row = database.prepare(`SELECT ${RUN_COLUMNS} WHERE br.id = ?`).get(id);
  return row ? botRunFromRow(row) : null;
};

const insertRun = (database, run) => {
  database
    .prepare(
      `INSERT INTO bot_runs (id, bot_id, schedule_id, chat_id, run_id, trigger,
        scheduled_for, fired_at, status, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      run.id,
      run.botId,
      run.scheduleId ?? null,
      run.chatId ?? null,
      run.runId ?? null,
      run.trigger,
      run.scheduledFor ?? null,
      run.firedAt,
      run.status,
      run.reason ?? null,
    );
  return botRunFromRow(
    database.prepare("SELECT * FROM bot_runs WHERE id = ?").get(run.id),
  );
};

/** The columns an update may change, by the field that names each. */
/**
 * Whether a Bot has `limit` enabled schedules it made itself, checked in
 * the write so two at once cannot both pass. No limit, none reached.
 */
const botMadeAtLimit = (database, botId, limit) =>
  typeof limit === "number" &&
  database
    .prepare(
      "SELECT COUNT(*) AS count FROM bot_schedules WHERE bot_id = ? AND created_by = 'bot' AND enabled = 1",
    )
    .get(botId).count >= limit;

const UPDATABLE = {
  enabled: ["enabled", (value) => (value ? 1 : 0)],
  kind: ["kind", String],
  missedPolicy: ["missed_policy", String],
  prompt: ["prompt", String],
  spec: ["spec", String],
  timezone: ["timezone", String],
  permissionCeiling: ["permission_ceiling", (value) => value ?? null],
};

/**
 * Why a run did not start, as its `reason` records it: missed while the
 * Host was off or asleep, its previous run still going, or a limit of runs
 * per hour.
 */
export const BOT_RUN_SKIP_REASONS = Object.freeze({
  botLimit: "bot-limit",
  missed: "missed",
  overlap: "overlap",
  scheduleLimit: "schedule-limit",
});

const runTitle = (prompt) => {
  const line = String(prompt).trim().split("\n")[0].trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line || "Scheduled run";
};

/**
 * Starts one run of a Bot, in the caller's transaction: its run chat in the
 * Bot's Project, its Chat run (the Bot's model, at its permission limit,
 * marked as a Bot run) and its `bot_runs` row.
 */
const startRun = (
  database,
  { bot, schedule, ids, trigger, scheduledFor, now },
) => {
  const project = database
    .prepare("SELECT id, path FROM projects WHERE id = ?")
    .get(bot.project_id);
  if (!project) throw new Error("The bot's project is missing.");
  // A schedule a Bot made runs with no more than the turn that made it.
  const permissionMode = schedule.permissionCeiling
    ? capBotPermission(schedule.permissionCeiling, bot.permission_limit)
    : bot.permission_limit;
  const modelSpeed = normalizeModelSpeed(bot.model_speed);
  const chat = chatToRow({
    createdAt: now,
    id: ids.chatId,
    model: bot.model,
    modelSpeed,
    permissionMode,
    projectId: project.id,
    provider: bot.provider,
    reasoningEffort: bot.reasoning_effort ?? null,
    title: runTitle(schedule.prompt),
    updatedAt: now,
  });
  database
    .prepare(
      "INSERT INTO chats (id, project_id, title, metadata, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      chat.id,
      project.id,
      chat.title,
      JSON.stringify(chat.metadata),
      now,
      now,
    );
  mutateRunQueue(database, {
    type: "enqueue",
    chatId: ids.chatId,
    id: ids.runId,
    request: {
      // Only this write sets it: the submit route's schema drops it.
      botRun: {
        botId: bot.id,
        botRunId: ids.botRunId,
        scheduleId: schedule.id,
        scheduledFor: scheduledFor ?? null,
      },
      checkpointsEnabled: true,
      mcpServers: parseJson(bot.mcp_servers, []),
      message: {
        id: `${ids.runId}-prompt`,
        parts: [{ text: schedule.prompt, type: "text" }],
        role: "user",
      },
      model: bot.model,
      modelSpeed,
      permissionMode,
      projectId: project.id,
      projectPath: project.path,
      projectReferences: [],
      provider: bot.provider,
      reasoningEffort: bot.reasoning_effort ?? null,
    },
  });
  database
    .prepare("UPDATE bot_schedules SET last_run_at = ? WHERE id = ?")
    .run(now, schedule.id);
  const run = insertRun(database, {
    botId: bot.id,
    chatId: ids.chatId,
    firedAt: now,
    id: ids.botRunId,
    runId: ids.runId,
    scheduleId: schedule.id,
    scheduledFor,
    status: "queued",
    trigger,
  });
  return { chat: loadChat(database, ids.chatId), run };
};

const countRecentRuns = (database, column, id, since) =>
  database
    .prepare(
      `SELECT COUNT(*) AS count FROM bot_runs WHERE ${column} = ?
      AND fired_at > ? AND run_id IS NOT NULL`,
    )
    .get(id, since).count;

/**
 * Which limit of runs per hour starting one more run would pass, as its
 * skip reason, or null.
 */
const overLimit = (database, { bot, schedule, limits = {}, now }) => {
  const since = new Date(Date.parse(now) - 60 * 60 * 1000).toISOString();
  if (
    limits.perSchedulePerHour !== undefined &&
    countRecentRuns(database, "schedule_id", schedule.id, since) >=
      limits.perSchedulePerHour
  ) {
    return BOT_RUN_SKIP_REASONS.scheduleLimit;
  }
  if (
    limits.perBotPerHour !== undefined &&
    countRecentRuns(database, "bot_id", bot.id, since) >= limits.perBotPerHour
  ) {
    return BOT_RUN_SKIP_REASONS.botLimit;
  }
  return null;
};

/**
 * One Bot schedule write, in the caller's transaction. Refusals are
 * statuses, not errors, since a write's errors reach its caller as text.
 *
 * - `create` `{ schedule, now }`: a schedule, with its next time.
 * - `update` `{ id, fields, expectedUpdatedAt?, now }`: its changed fields,
 *   merged with the schedule as it is now and checked (`invalid` with a
 *   `code`), and the next time they give. `conflict` when it changed since
 *   `expectedUpdatedAt`.
 * - `remove` `{ id }`.
 * - `fire` `{ id, occurrence, expectedUpdatedAt, nextRunAt, missed, limits,
 *   ids, now }`: one due occurrence of a schedule, as it was read
 *   (`expectedUpdatedAt`, `occurrence` its next time): claimed, then
 *   recorded as `missed`, skipped (overlap, limits) or started, and the
 *   schedule moved on to `nextRunAt` (a `once` schedule is then disabled).
 *   A schedule changed since it was read is `stale`, and an occurrence
 *   already claimed a `duplicate`.
 * - `run-now` `{ id, ids, limits, now }`: a run of the schedule now,
 *   outside its times; `refused` with a `reason` while its previous run is
 *   going or over a limit.
 *
 * Returns `{ schedule, botId, status, code, reason, run, chat }` as it
 * applies; `gone` when there is no such schedule.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ type: string, [key: string]: any }} operation
 */
export function writeBotSchedules(database, operation) {
  const now = operation.now ?? new Date().toISOString();
  if (operation.type === "create") {
    const { schedule } = operation;
    if (
      schedule.createdBy === "bot" &&
      schedule.enabled !== false &&
      botMadeAtLimit(database, schedule.botId, operation.botMadeLimit)
    )
      return {
        botId: schedule.botId,
        reason: "bot-made-limit",
        schedule: null,
        status: "refused",
      };
    database
      .prepare(
        `INSERT INTO bot_schedules (id, bot_id, kind, spec, timezone, prompt,
          enabled, next_run_at, missed_policy, created_by, permission_ceiling,
          created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        schedule.id,
        schedule.botId,
        schedule.kind,
        schedule.spec,
        schedule.timezone,
        schedule.prompt,
        schedule.enabled === false ? 0 : 1,
        schedule.nextRunAt ?? null,
        schedule.missedPolicy ?? "run-once",
        schedule.createdBy ?? "user",
        schedule.permissionCeiling ?? null,
        schedule.createdAt ?? now,
        now,
      );
    return {
      botId: schedule.botId,
      schedule: readBotSchedule(database, { id: schedule.id }),
      status: "created",
    };
  }

  const row = readScheduleRow(database, operation.id);
  if (!row) return { botId: null, schedule: null, status: "gone" };

  if (operation.type === "update") {
    const current = scheduleFromRow(row);
    const unchanged = (status, extra = {}) => ({
      botId: row.bot_id,
      schedule: current,
      status,
      ...extra,
    });
    if (
      operation.expectedUpdatedAt !== undefined &&
      operation.expectedUpdatedAt !== row.updated_at
    ) {
      return unchanged("conflict");
    }
    const fields = {};
    for (const field of Object.keys(UPDATABLE)) {
      if (Object.hasOwn(operation.fields ?? {}, field)) {
        const value = operation.fields[field];
        fields[field] = typeof value === "string" ? value.trim() : value;
      }
    }
    const merged = { ...current, ...fields };
    const code = checkBotSchedule(merged, { now: new Date(now) });
    if (code) return unchanged("invalid", { code });
    if (
      merged.enabled &&
      !current.enabled &&
      current.createdBy === "bot" &&
      botMadeAtLimit(database, row.bot_id, operation.botMadeLimit)
    )
      return unchanged("refused", { reason: "bot-made-limit" });
    const next = merged.enabled
      ? nextBotScheduleRun(merged, new Date(now))
      : null;
    const sets = [];
    const values = [];
    for (const [field, [column, encode]] of Object.entries(UPDATABLE)) {
      if (!Object.hasOwn(fields, field)) continue;
      sets.push(`${column} = ?`);
      values.push(encode(fields[field]));
    }
    // The version a client sends back always moves, even within a millisecond.
    const version = new Date(
      Math.max(Date.parse(now), Date.parse(row.updated_at) + 1),
    ).toISOString();
    database
      .prepare(
        `UPDATE bot_schedules SET ${[...sets, "next_run_at = ?", "updated_at = ?"].join(", ")} WHERE id = ?`,
      )
      .run(...values, next ? next.toISOString() : null, version, row.id);
    return {
      botId: row.bot_id,
      schedule: readBotSchedule(database, { id: row.id }),
      status: "updated",
    };
  }

  if (operation.type === "remove") {
    database.prepare("DELETE FROM bot_schedules WHERE id = ?").run(row.id);
    return {
      botId: row.bot_id,
      schedule: scheduleFromRow(row),
      status: "removed",
    };
  }

  const bot = database
    .prepare("SELECT * FROM bots WHERE id = ?")
    .get(row.bot_id);
  if (!bot) return { botId: null, schedule: null, status: "gone" };
  const schedule = scheduleFromRow(row);
  const result = (status, extra = {}) => ({
    botId: bot.id,
    schedule: readBotSchedule(database, { id: row.id }),
    status,
    ...extra,
  });
  const previousRunLive = () =>
    Boolean(
      database
        .prepare(
          `SELECT 1 FROM bot_runs br JOIN chat_runs cr ON cr.id = br.run_id
          WHERE br.schedule_id = ? AND cr.status IN (${live}) LIMIT 1`,
        )
        .get(row.id),
    );

  if (operation.type === "run-now") {
    const reason = previousRunLive()
      ? BOT_RUN_SKIP_REASONS.overlap
      : overLimit(database, { bot, limits: operation.limits, now, schedule });
    if (reason) return result("refused", { reason });
    const started = startRun(database, {
      bot,
      ids: operation.ids,
      now,
      schedule,
      scheduledFor: null,
      trigger: "manual",
    });
    return result("started", started);
  }

  if (operation.type === "fire") {
    const { occurrence } = operation;
    if (
      row.enabled !== 1 ||
      row.updated_at !== operation.expectedUpdatedAt ||
      row.next_run_at !== occurrence
    ) {
      return result("stale");
    }
    const claimed = database
      .prepare(
        "SELECT 1 FROM bot_runs WHERE schedule_id = ? AND scheduled_for = ?",
      )
      .get(row.id, occurrence);
    // Moving on is part of firing, whatever the occurrence comes to.
    database
      .prepare(
        "UPDATE bot_schedules SET next_run_at = ?, enabled = ? WHERE id = ?",
      )
      .run(
        operation.nextRunAt ?? null,
        row.kind === "once" ? 0 : row.enabled,
        row.id,
      );
    if (claimed) return result("duplicate");
    const skip = (status, reason) =>
      result(status, {
        reason,
        run: insertRun(database, {
          botId: bot.id,
          firedAt: now,
          id: operation.ids.botRunId,
          reason,
          scheduleId: row.id,
          scheduledFor: occurrence,
          status,
          trigger: "schedule",
        }),
      });
    if (operation.missed) return skip("missed", BOT_RUN_SKIP_REASONS.missed);
    const reason = previousRunLive()
      ? BOT_RUN_SKIP_REASONS.overlap
      : overLimit(database, { bot, limits: operation.limits, now, schedule });
    if (reason) return skip("skipped", reason);
    const started = startRun(database, {
      bot,
      ids: operation.ids,
      now,
      schedule,
      scheduledFor: occurrence,
      trigger: "schedule",
    });
    return result("started", started);
  }

  throw new Error("Unknown bot schedule operation.");
}

/**
 * The `bot-runs` write.
 *
 * - `pin` `{ id, pinned }`: a pinned run is never removed. `gone` when there
 *   is no such run.
 * - `prune` `{ botId, keep, now, busyChatIds }`: removes a Bot's runs past
 *   the newest `keep` of each schedule (runs of removed schedules count as
 *   one), with their run chats and the chats of tasks those delegated.
 *   Kept whatever their age: pinned runs, runs started in the last hour
 *   (the limits count them), and runs whose chat is pinned in the chat
 *   list, was gone on with, or has anything going in it or in a task it
 *   delegated (a live Chat run, or a turn in `busyChatIds`). Returns the
 *   removed chats with the Project path their checkpoints are in.
 *
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ type: string, [key: string]: any }} operation
 */
export function writeBotRuns(database, operation) {
  if (operation.type === "pin") {
    const row = database
      .prepare("SELECT bot_id FROM bot_runs WHERE id = ?")
      .get(operation.id);
    if (!row) return { botId: null, run: null, status: "gone" };
    database
      .prepare("UPDATE bot_runs SET pinned = ? WHERE id = ?")
      .run(operation.pinned ? 1 : 0, operation.id);
    return {
      botId: row.bot_id,
      run: readBotRun(database, operation.id),
      status: "pinned",
    };
  }

  if (operation.type === "prune") {
    const { botId, keep } = operation;
    const now = operation.now ?? new Date().toISOString();
    const since = new Date(Date.parse(now) - 60 * 60 * 1000).toISOString();
    const busy = new Set(operation.busyChatIds ?? []);
    const candidates = database
      .prepare(
        `SELECT id, chat_id FROM (
          SELECT id, chat_id, pinned, fired_at, ROW_NUMBER() OVER (
            PARTITION BY COALESCE(schedule_id, '')
            ORDER BY fired_at DESC, id DESC) AS position
          FROM bot_runs WHERE bot_id = ?)
        WHERE position > ? AND pinned = 0 AND fired_at < ?`,
      )
      .all(botId, keep, since);
    // The run chat and the chats of tasks it delegated, all the way down.
    const treeOf = database.prepare(
      `WITH RECURSIVE tree(id) AS (
        SELECT ? UNION
        SELECT dt.child_chat_id FROM delegated_tasks dt
        JOIN tree ON dt.parent_chat_id = tree.id)
      SELECT tree.id FROM tree JOIN chats c ON c.id = tree.id`,
    );
    const runChat = database.prepare(
      `SELECT json_extract(c.metadata, '$.pinned') AS pinned,
        (SELECT COUNT(*) FROM chat_runs WHERE chat_id = c.id) AS runs,
        (SELECT COUNT(*) FROM chat_messages WHERE chat_id = c.id) AS messages
      FROM chats c WHERE c.id = ?`,
    );
    const liveIn = (ids) =>
      Boolean(
        database
          .prepare(
            `SELECT 1 FROM chat_runs WHERE status IN (${live})
            AND chat_id IN (${ids.map(() => "?").join(", ")}) LIMIT 1`,
          )
          .get(...ids),
      );
    // Kept: a chat pinned in the chat list, one someone went on with (a
    // second Chat run, or more than the prompt and its answer), and one
    // where anything is still going, in it or in a task it delegated.
    const kept = (chatId) => {
      const chat = runChat.get(chatId);
      if (!chat) return { kept: false, chatIds: [] };
      const chatIds = treeOf.all(chatId).map((row) => row.id);
      return {
        chatIds,
        kept:
          chat.pinned === 1 ||
          chat.runs > 1 ||
          chat.messages > 2 ||
          chatIds.some((id) => busy.has(id)) ||
          liveIn(chatIds),
      };
    };
    const project = database
      .prepare(
        "SELECT p.path FROM bots b JOIN projects p ON p.id = b.project_id WHERE b.id = ?",
      )
      .get(botId);
    const removeRun = database.prepare("DELETE FROM bot_runs WHERE id = ?");
    const removeChat = database.prepare("DELETE FROM chats WHERE id = ?");
    const removedChatIds = [];
    const removedRunIds = [];
    for (const row of candidates) {
      const tree = row.chat_id ? kept(row.chat_id) : { chatIds: [] };
      if (tree.kept) continue;
      removeRun.run(row.id);
      removedRunIds.push(row.id);
      for (const chatId of tree.chatIds) {
        removeChat.run(chatId);
        removedChatIds.push(chatId);
      }
    }
    return {
      botId: removedRunIds.length > 0 ? botId : null,
      projectPath: project?.path ?? null,
      removedChatIds,
      removedRunIds,
      status: "pruned",
    };
  }

  throw new Error(`Unknown bot-runs write: ${operation.type}`);
}
