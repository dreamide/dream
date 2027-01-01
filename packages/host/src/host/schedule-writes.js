// Changing schedules (GLOSSARY.md, Schedule), on the one catalog writer
// (state-writes.js). A time that comes is one write: the schedule moves on
// to its next time, and either its chat is made with the prompt queued in it
// or the time is noted as passed over, all or nothing.
import {
  nextScheduleTime,
  scheduleName,
} from "@dream/protocol/schedule-times.js";
import { loadListedChat } from "./catalog-store.js";
import { startHubRun } from "./hub-store.js";
import { readSchedule } from "./schedule-store.js";

const nextAtOf = (schedule, now) =>
  nextScheduleTime(schedule, new Date(now))?.toISOString() ?? null;

/**
 * The latest chat of a schedule still working on what the schedule asked,
 * or waiting on an approval for it; undefined when there is none. A chat
 * the user archived no longer counts.
 */
const unfinishedChat = (database, schedule) =>
  database
    .prepare(
      `SELECT chats.id, chats.created_at, chat_runs.status FROM chats
      JOIN chat_runs ON chat_runs.id = json_extract(chats.metadata, '$.schedule.runId')
      WHERE chats.project_id = ? AND chats.deleted_at IS NULL
      AND json_extract(chats.metadata, '$.schedule.id') = ?
      AND chat_runs.status IN ('queued', 'running', 'waiting')
      ORDER BY chats.created_at DESC LIMIT 1`,
    )
    .get(schedule.projectId, schedule.id);

const saveFields = (database, id, fields, { enabled, nextAt, now }) =>
  database
    .prepare(
      `UPDATE schedules SET title = ?, prompt = ?, mentions = ?, kind = ?,
        spec = ?, timezone = ?, provider = ?, model = ?, model_speed = ?,
        reasoning_effort = ?, permission_mode = ?, enabled = ?, next_at = ?,
        updated_at = ? WHERE id = ?`,
    )
    .run(
      fields.title ?? "",
      fields.prompt,
      JSON.stringify({ references: fields.references, skills: fields.skills }),
      fields.kind,
      fields.spec,
      fields.timezone,
      fields.provider,
      fields.model,
      fields.modelSpeed,
      fields.reasoningEffort,
      fields.permissionMode,
      Number(enabled),
      nextAt,
      now,
      id,
    );

/** Makes the schedule's chat, with its prompt queued as the first message. */
const startChat = (database, schedule, { chat, dueAt, late, now, run }) => {
  const started = startHubRun(database, { chat, run });
  database
    .prepare(
      "UPDATE chats SET metadata = json_set(metadata, '$.schedule', json(?)) WHERE id = ?",
    )
    .run(
      JSON.stringify({
        id: schedule.id,
        name: scheduleName(schedule),
        runId: run.id,
        dueAt,
        startedAt: now,
        late,
        // The note moves from the schedule to the chat that followed.
        skipped: schedule.skipped,
        unread: true,
      }),
      chat.id,
    );
  database
    .prepare("UPDATE schedules SET skipped = NULL WHERE id = ?")
    .run(schedule.id);
  return {
    chat: loadListedChat(database, chat.id),
    chatIds: started.queue.chatIds,
    projectId: schedule.projectId,
    status: "started",
  };
};

/**
 * One schedule write, in the caller's transaction. Refusals are statuses,
 * not errors, since a write's errors reach its caller as text; `gone` when
 * there is no such schedule.
 *
 * - `create` `{ id, projectId, fields, now }`; `update` `{ id, fields, now }`:
 *   checked fields (schedule-times.js, validateSchedule).
 * - `pause` `{ id, paused, now }`: `past` when a one-off time went by while
 *   it was paused.
 * - `remove` `{ id }`: its chats stay.
 * - `due` `{ id, occurrence, updatedAt, late, chat, run, now }`: the time
 *   `occurrence` came. `stale` when the schedule changed since it was read,
 *   `skipped` while its last chat is unfinished, else `started`.
 * - `start` `{ id, chat, run, now }`: the user started it, outside its times.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ type: string, [key: string]: any }} operation
 */
export function writeSchedules(database, operation) {
  const { fields, id, now, type } = operation;
  if (type === "create") {
    if (
      !database
        .prepare("SELECT 1 FROM projects WHERE id = ?")
        .get(operation.projectId)
    )
      return { status: "gone" };
    database
      .prepare(
        `INSERT INTO schedules (id, project_id, prompt, kind, spec, timezone,
          provider, model, model_speed, permission_mode, created_at, updated_at)
        VALUES (?, ?, '', '', '', '', '', '', '', '', ?, ?)`,
      )
      .run(id, operation.projectId, now, now);
    saveFields(database, id, fields, {
      enabled: true,
      nextAt: nextAtOf(fields, now),
      now,
    });
    return { projectId: operation.projectId, status: "saved" };
  }

  const schedule = readSchedule(database, { id });
  if (!schedule) return { status: "gone" };
  const { projectId } = schedule;

  if (type === "update") {
    saveFields(database, id, fields, {
      enabled: schedule.enabled,
      nextAt: schedule.enabled ? nextAtOf(fields, now) : null,
      now,
    });
    return { projectId, status: "saved" };
  }
  if (type === "pause") {
    const nextAt = operation.paused ? null : nextAtOf(schedule, now);
    if (!operation.paused && nextAt === null) return { status: "past" };
    database
      .prepare(
        "UPDATE schedules SET enabled = ?, next_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(Number(!operation.paused), nextAt, now, id);
    return { projectId, status: "saved" };
  }
  if (type === "remove") {
    database.prepare("DELETE FROM schedules WHERE id = ?").run(id);
    return { projectId, status: "saved" };
  }
  if (type === "start") {
    return startChat(database, schedule, {
      ...operation,
      dueAt: null,
      late: false,
    });
  }
  if (type === "due") {
    const { occurrence } = operation;
    if (
      schedule.nextAt !== occurrence ||
      schedule.updatedAt !== operation.updatedAt
    )
      return { status: "stale" };
    database
      .prepare("UPDATE schedules SET next_at = ? WHERE id = ?")
      .run(nextAtOf(schedule, now), id);
    const unfinished = unfinishedChat(database, schedule);
    if (!unfinished)
      return startChat(database, schedule, { ...operation, dueAt: occurrence });
    database.prepare("UPDATE schedules SET skipped = ? WHERE id = ?").run(
      JSON.stringify({
        chatId: unfinished.id,
        chatStartedAt: unfinished.created_at,
        count: (schedule.skipped?.count ?? 0) + 1,
        lastAt: occurrence,
        reason: unfinished.status === "waiting" ? "waiting" : "running",
      }),
      id,
    );
    return { projectId, status: "skipped" };
  }
  throw new Error("Unknown schedule operation.");
}
