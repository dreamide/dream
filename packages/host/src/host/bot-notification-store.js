// What Bots told their users (GLOSSARY.md, Bot notification). Every write
// runs on the one catalog writer (state-writes.js). A notification is a
// message a Bot chose to send (`notify_user`), or one the run store makes in
// the same transaction as the run's status: a Bot run that failed, or that
// waits on an approval. Nothing else makes one: a run that ends well and says
// nothing says nothing.
//
// Read state is the Host's, so it is the same in every client. Delivery is a
// claim: the first client that claims a notification shows it, and no client
// shows it again, across windows, restarts and the tray.
import { randomUUID } from "node:crypto";

export const BOT_NOTIFICATION_KINDS = Object.freeze([
  "approval",
  "failed",
  "message",
]);
export const BOT_NOTIFICATION_URGENCIES = Object.freeze([
  "low",
  "normal",
  "high",
]);
export const BOT_NOTIFICATION_TITLE_MAX_LENGTH = 120;
export const BOT_NOTIFICATION_BODY_MAX_LENGTH = 2000;
/** How many messages a Bot may send in an hour. */
export const BOT_NOTIFICATIONS_PER_HOUR = 20;
/** How many notifications a Bot keeps; older ones go as new ones come. */
const KEPT_PER_BOT = 200;

/** A `bot_notifications` row as clients see it. */
export const botNotificationFromRow = (row) => ({
  id: row.id,
  botId: row.bot_id,
  runId: row.run_id ?? null,
  chatId: row.chat_id ?? null,
  kind: row.kind,
  title: row.title,
  body: row.body,
  urgency: row.urgency,
  createdAt: row.created_at,
  readAt: row.read_at ?? null,
});

const clip = (value, max) => {
  const text = String(value ?? "").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/**
 * Adds one notification in the caller's transaction, marks its run as
 * having notified, and keeps the Bot's newest only.
 */
const insertNotification = (
  database,
  { botId, runId, chatId, kind, title, body, urgency, now },
) => {
  const id = randomUUID();
  database
    .prepare(
      `INSERT INTO bot_notifications (id, bot_id, run_id, chat_id, kind,
        title, body, urgency, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      botId,
      runId ?? null,
      chatId ?? null,
      kind,
      clip(title, BOT_NOTIFICATION_TITLE_MAX_LENGTH),
      clip(body, BOT_NOTIFICATION_BODY_MAX_LENGTH),
      urgency,
      now,
    );
  if (runId)
    database
      .prepare("UPDATE bot_runs SET notified = 1 WHERE id = ?")
      .run(runId);
  // Newest by time, then by insertion; the one just added always stays.
  database
    .prepare(
      `DELETE FROM bot_notifications WHERE bot_id = ? AND id != ? AND id NOT IN (
        SELECT id FROM bot_notifications WHERE bot_id = ?
        ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
    )
    .run(botId, id, botId, KEPT_PER_BOT);
  return botNotificationFromRow(
    database.prepare("SELECT * FROM bot_notifications WHERE id = ?").get(id),
  );
};

/**
 * Tells a Bot's user about its run whose Chat run is `chatRunId`, in the
 * run store's transaction: it `failed` (with why, `body`), or waits on an
 * `approval`. A task the run delegated is unattended too: its approval is
 * told as the run's, opening the task's chat; how a task ends is the run's
 * to report. Not a Bot run, nothing. The Bot told is added to
 * `effects.notifiedBotIds`.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ chatRunId: string, kind: "failed" | "approval", body?: string | null,
 *   now: string, effects?: { notifiedBotIds?: string[] } }} notice
 */
export const notifyBotRun = (
  database,
  { chatRunId, kind, body, now, effects },
) => {
  const select = `SELECT br.id, br.bot_id, br.chat_id, c.title AS chat_title,
      bs.prompt AS schedule_prompt
    FROM bot_runs br LEFT JOIN chats c ON c.id = br.chat_id
    LEFT JOIN bot_schedules bs ON bs.id = br.schedule_id`;
  let run = database.prepare(`${select} WHERE br.run_id = ?`).get(chatRunId);
  let chatId = run?.chat_id ?? null;
  if (!run && kind === "approval") {
    const task = database
      .prepare(
        `SELECT chat_id, json_extract(request, '$.botRun.botRunId') AS bot_run_id
        FROM chat_runs WHERE id = ?
          AND json_extract(request, '$.botRun.delegated') = 1`,
      )
      .get(chatRunId);
    run = task?.bot_run_id
      ? database.prepare(`${select} WHERE br.id = ?`).get(task.bot_run_id)
      : undefined;
    chatId = task?.chat_id ?? null;
  }
  if (!run) return;
  insertNotification(database, {
    body: body ?? "",
    botId: run.bot_id,
    chatId,
    kind,
    now,
    runId: run.id,
    title: run.chat_title ?? String(run.schedule_prompt ?? "").split("\n")[0],
    urgency: kind === "approval" ? "high" : "normal",
  });
  effects?.notifiedBotIds?.push(run.bot_id);
};

/** Every notification a Bot keeps, newest first. */
export const readBotNotifications = (database, { botId }) =>
  database
    .prepare(
      `SELECT * FROM bot_notifications WHERE bot_id = ?
      ORDER BY created_at DESC, rowid DESC`,
    )
    .all(botId)
    .map(botNotificationFromRow);

/**
 * How many unread notifications each Bot on this host has, and the chats
 * that are its runs' (whose turns a window does not announce itself).
 */
export const readBotNotificationSummary = (database) => ({
  unread: Object.fromEntries(
    database
      .prepare(
        "SELECT bot_id, COUNT(*) AS unread FROM bot_notifications WHERE read_at IS NULL GROUP BY bot_id",
      )
      .all()
      .map((row) => [row.bot_id, row.unread]),
  ),
  runChatIds: database
    .prepare(
      "SELECT DISTINCT chat_id FROM bot_runs WHERE chat_id IS NOT NULL ORDER BY chat_id",
    )
    .all()
    .map((row) => row.chat_id),
});

/**
 * One notification operation. Each answers with what changed and, when a
 * Bot's notifications changed for its clients, that Bot (`botId`).
 *
 * - `create`: a message from a Bot (`notify_user`). Refused with
 *   `{ refused: "rate-limit" }` past BOT_NOTIFICATIONS_PER_HOUR. A run that
 *   is not the Bot's is dropped from it.
 * - `read`: marks a Bot's notifications read, the ones in `ids` or all.
 * - `deliver`: claims every notification of the Bots in `botIds` (those
 *   the client knows) that no client has claimed, and answers with the
 *   unread ones, oldest first, for this client alone to show.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {any} operation
 */
export function writeBotNotifications(database, operation) {
  const now = operation.now ?? new Date().toISOString();
  if (operation.type === "create") {
    const { botId, runId, title, body, urgency = "normal" } = operation;
    if (!database.prepare("SELECT 1 FROM bots WHERE id = ?").get(botId))
      return { refused: "not-found" };
    if (!BOT_NOTIFICATION_URGENCIES.includes(urgency))
      throw new Error("Invalid urgency.");
    const since = new Date(Date.parse(now) - 3_600_000).toISOString();
    const sent = database
      .prepare(
        "SELECT COUNT(*) AS count FROM bot_notifications WHERE bot_id = ? AND kind = 'message' AND created_at > ?",
      )
      .get(botId, since).count;
    if (sent >= BOT_NOTIFICATIONS_PER_HOUR) return { refused: "rate-limit" };
    const run = runId
      ? database
          .prepare(
            "SELECT id, chat_id FROM bot_runs WHERE id = ? AND bot_id = ?",
          )
          .get(runId, botId)
      : null;
    const notification = insertNotification(database, {
      body,
      botId,
      // Where it was said: the turn's chat, a delegated task's included.
      chatId: operation.chatId ?? run?.chat_id ?? null,
      kind: "message",
      now,
      runId: run?.id ?? null,
      title,
      urgency,
    });
    return { botId, notification };
  }
  if (operation.type === "read") {
    const { botId, ids } = operation;
    const marked = Array.isArray(ids)
      ? ids.reduce(
          (count, id) =>
            count +
            Number(
              database
                .prepare(
                  "UPDATE bot_notifications SET read_at = ? WHERE id = ? AND bot_id = ? AND read_at IS NULL",
                )
                .run(now, id, botId).changes,
            ),
          0,
        )
      : Number(
          database
            .prepare(
              "UPDATE bot_notifications SET read_at = ? WHERE bot_id = ? AND read_at IS NULL",
            )
            .run(now, botId).changes,
        );
    return marked > 0 ? { botId, marked } : { marked };
  }
  if (operation.type === "deliver") {
    const botIds = Array.isArray(operation.botIds) ? operation.botIds : [];
    if (botIds.length === 0) return { notifications: [] };
    const claimed = database
      .prepare(
        `UPDATE bot_notifications SET delivered_at = ?
        WHERE delivered_at IS NULL
          AND bot_id IN (SELECT value FROM json_each(?)) RETURNING *`,
      )
      .all(now, JSON.stringify(botIds));
    return {
      notifications: claimed
        .filter((row) => row.read_at == null)
        .map(botNotificationFromRow)
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)),
    };
  }
  throw new Error("Unknown bot notification operation.");
}
