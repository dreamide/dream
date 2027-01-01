// Reading schedules (GLOSSARY.md, Schedule). schedule-writes.js changes them.

const scheduleFromRow = (row) => {
  const { references = [], skills = [] } = JSON.parse(row.mentions);
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title ?? "",
    prompt: row.prompt,
    references,
    skills,
    kind: row.kind,
    spec: row.spec,
    timezone: row.timezone,
    provider: row.provider,
    model: row.model,
    modelSpeed: row.model_speed,
    reasoningEffort: row.reasoning_effort,
    permissionMode: row.permission_mode,
    enabled: row.enabled === 1,
    nextAt: row.next_at,
    skipped: row.skipped ? JSON.parse(row.skipped) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

/** One schedule, or null. */
export const readSchedule = (database, { id }) => {
  const row = database.prepare("SELECT * FROM schedules WHERE id = ?").get(id);
  return row ? scheduleFromRow(row) : null;
};

/** A Project's schedules, oldest first. */
export const readSchedules = (database, { projectId }) =>
  database
    .prepare(
      "SELECT * FROM schedules WHERE project_id = ? ORDER BY created_at, id",
    )
    .all(projectId)
    .map(scheduleFromRow);

/** Schedules whose next time is at or before `now`, earliest first. */
export const readDueSchedules = (database, { now }) =>
  database
    .prepare("SELECT * FROM schedules WHERE next_at <= ? ORDER BY next_at, id")
    .all(now)
    .map(scheduleFromRow);

/** One snapshot for the scheduler timer and the local activity display. */
export const readScheduleSummary = (database) =>
  database
    .prepare(
      "SELECT MIN(next_at) AS next, COUNT(next_at) AS count FROM schedules",
    )
    .get();

/** Chats a schedule made whose prompt is queued and was never sent. */
export const readUnsentScheduleChats = (database) =>
  database
    .prepare(
      `SELECT chats.id FROM chat_runs JOIN chats ON chats.id = chat_runs.chat_id
      WHERE chat_runs.status = 'queued' AND chats.deleted_at IS NULL
      AND json_extract(chats.metadata, '$.schedule.runId') = chat_runs.id`,
    )
    .all()
    .map((row) => row.id);
