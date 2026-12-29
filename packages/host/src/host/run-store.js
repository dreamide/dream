// Durable command receipts and queue state. All mutations run on the one
// catalog writer; claiming work commits before invoking a provider.
import { createHash } from "node:crypto";
import {
  enqueueDelegatedTask,
  readDelegatedRunStates,
  readDelegatedTasks,
} from "./delegation-store.js";

const live = "'running', 'waiting'";
const DATA_URL_DIGEST_MARKER = ";sha256=";

const compactDataUrl = (url) => {
  if (typeof url !== "string" || !url.startsWith("data:")) {
    return url;
  }
  const commaIndex = url.indexOf(",");
  if (commaIndex === -1) {
    return url;
  }
  const header = url.slice(0, commaIndex);
  const mediaType =
    header.slice("data:".length).split(";")[0] || "application/octet-stream";
  const digest = createHash("sha256").update(url, "utf8").digest("hex");
  return `data:${mediaType}${DATA_URL_DIGEST_MARKER}${digest}`;
};

/**
 * Replaces inline data URLs in a run request with deterministic SHA-256
 * placeholders so terminal receipts do not retain multi-MB base64 attachments
 * while preserving idempotent duplicate-submission detection and text previews.
 */
export const compactSettledRunRequest = (request) => {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return request;
  }
  const parts = request.message?.parts;
  if (!Array.isArray(parts)) {
    return request;
  }
  let changed = false;
  const compactedParts = parts.map((part) => {
    if (
      !part ||
      typeof part !== "object" ||
      typeof part.url !== "string" ||
      !part.url.startsWith("data:") ||
      part.url.includes(DATA_URL_DIGEST_MARKER)
    ) {
      return part;
    }
    const compactedUrl = compactDataUrl(part.url);
    if (compactedUrl === part.url) {
      return part;
    }
    changed = true;
    return { ...part, url: compactedUrl };
  });
  if (!changed) {
    return request;
  }
  return {
    ...request,
    message: {
      ...request.message,
      parts: compactedParts,
    },
  };
};

const compactStoredRunRows = (db, rows) => {
  if (rows.length === 0) return;
  const update = db.prepare("UPDATE chat_runs SET request = ? WHERE id = ?");
  for (const item of rows) {
    try {
      const parsed = JSON.parse(item.request);
      const compacted = compactSettledRunRequest(parsed);
      if (compacted !== parsed) {
        update.run(JSON.stringify(compacted), item.id);
      }
    } catch {
      // Leave malformed JSON untouched.
    }
  }
};

const compactSettledRunById = (db, chatId, id) => {
  const candidate = db
    .prepare(
      "SELECT id, request FROM chat_runs WHERE chat_id = ? AND id = ? AND status IN ('completed', 'cancelled') AND instr(request, 'data:') > 0",
    )
    .get(chatId, id);
  if (candidate) {
    compactStoredRunRows(db, [candidate]);
  }
};

const compactCancelledRunsForChat = (db, chatId) => {
  const candidates = db
    .prepare(
      "SELECT id, request FROM chat_runs WHERE chat_id = ? AND status = 'cancelled' AND instr(request, 'data:') > 0",
    )
    .all(chatId);
  compactStoredRunRows(db, candidates);
};

const row = (value) =>
  value && {
    id: value.id,
    chatId: value.chat_id,
    position: value.position,
    status: value.status,
    request: JSON.parse(value.request),
    error: value.error,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  };

/**
 * One Chat run by its id, with its chat's Project, or null.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} runId
 */
export const readRun = (db, runId) => {
  const found = db
    .prepare(
      `SELECT r.*, c.project_id AS project_id FROM chat_runs r
      JOIN chats c ON c.id = r.chat_id WHERE r.id = ?`,
    )
    .get(runId);
  return found ? { ...row(found), projectId: found.project_id } : null;
};

// The worker's last recheck and the writer's claim agree on eligibility.
// Only the writer needs the submission itself.
export const nextDispatchableRunId = (db, chatId) =>
  db
    .prepare(`SELECT r.id FROM chat_runs r JOIN chats c ON c.id = r.chat_id
    WHERE r.chat_id = ? AND r.status = 'queued' AND c.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM chat_queues WHERE chat_id = c.id AND paused = 1)
    AND NOT EXISTS (SELECT 1 FROM chat_runs WHERE chat_id = c.id AND status IN (${live}))
    ORDER BY r.position, r.id LIMIT 1`)
    .get(chatId)?.id;

export const readRunQueue = (db, chatId) => {
  // The save worker can commit a failure between these reads. Read the
  // pause flag and run statuses from the same SQLite snapshot.
  db.exec("SAVEPOINT run_queue_snapshot");
  try {
    const delegatedTasks = readDelegatedTasks(db, chatId).map(
      ({ id, title, status, model, prompt, error }) => ({
        id,
        title,
        status,
        model,
        prompt,
        error,
      }),
    );
    return {
      ...(delegatedTasks.length ? { delegatedTasks } : {}),
      paused: Boolean(
        db
          .prepare("SELECT paused FROM chat_queues WHERE chat_id = ?")
          .get(chatId)?.paused ||
          db.prepare("SELECT deleted_at FROM chats WHERE id = ?").get(chatId)
            ?.deleted_at,
      ),
      // Queue views need neither attachment bodies nor MCP credentials. Keep
      // actionable runs plus a small terminal tail; receipts remain on disk.
      runs: db
        .prepare(`SELECT id, chat_id AS chatId, position, status, error,
    created_at AS createdAt, updated_at AS updatedAt,
    json_extract(request, '$.provider') AS provider, json_extract(request, '$.model') AS model,
    COALESCE((SELECT substr(group_concat(json_extract(value, '$.text'), char(10)), 1, 1500)
      FROM json_each(request, '$.message.parts') WHERE json_extract(value, '$.type') = 'text'), '') AS text
    FROM chat_runs WHERE chat_id = ? AND (status NOT IN ('completed', 'cancelled') OR
      id IN (SELECT id FROM chat_runs WHERE chat_id = ? ORDER BY position DESC LIMIT 20))
    ORDER BY position, id`)
        .all(chatId, chatId),
    };
  } finally {
    db.exec("RELEASE run_queue_snapshot");
  }
};

const HOST_STOPPED =
  "Host stopped before completion. Review the transcript before retrying.";

const recoverQueues = (db, now) => {
  db.prepare(
    `UPDATE chat_runs SET status = 'interrupted', error = ?, updated_at = ? WHERE status IN (${live})`,
  ).run(HOST_STOPPED, now);
  db.exec("UPDATE chat_queues SET paused = 1");
  // Old clients embedded credentials in receipts. Never enable additional
  // host tools on a recovered request that carried its own server list.
  db.exec(`UPDATE chat_runs SET request = json_set(request, '$.mcpServers', json('[]'))
      WHERE instr(request, '"mcpServers"') > 0 AND json_array_length(request, '$.mcpServers') > 0`);
  return true;
};

const checkDuplicate = (existing, { chatId, id, request }) => {
  const isTerminal =
    existing.status === "completed" || existing.status === "cancelled";
  const existingRequest = isTerminal
    ? compactSettledRunRequest(existing.request)
    : existing.request;
  const incomingRequest = isTerminal
    ? compactSettledRunRequest(request)
    : request;
  if (
    existing.chatId !== chatId ||
    JSON.stringify(existingRequest) !== JSON.stringify(incomingRequest)
  ) {
    throw new Error("Request ID already belongs to a different submission.");
  }
  return { id, duplicate: true };
};

const enqueueRun = (db, operation, now) => {
  const { chatId, id, request } = operation;
  if (request?.mcpServers?.length) {
    throw new Error(
      "Configure MCP servers on this host before submitting a run. Update the client to use host settings.",
    );
  }
  const existing = row(
    db.prepare("SELECT * FROM chat_runs WHERE id = ?").get(id),
  );
  if (existing) return checkDuplicate(existing, operation);
  // A concurrent draft edit between preparation and enqueue must not leave
  // the first turn and the now-frozen conversation with different prompts.
  if (request.chatPrompt !== undefined) {
    const saved = db
      .prepare(
        "SELECT json_extract(metadata, '$.chatPrompt') AS prompt FROM chats WHERE id = ?",
      )
      .get(chatId);
    if ((saved?.prompt ?? "") !== request.chatPrompt)
      throw new Error("Chat prompt changed. Reopen the chat before sending.");
  }
  // Only a fresh submission resumes the queue. Commit that decision with
  // the run, so a later Pause still holds when the receipt reaches its client.
  db.prepare(
    "INSERT INTO chat_queues (chat_id, paused) VALUES (?, 0) ON CONFLICT(chat_id) DO UPDATE SET paused = 0",
  ).run(chatId);
  const position = db
    .prepare(
      "SELECT COALESCE(MAX(position), 0) + 1 AS position FROM chat_runs WHERE chat_id = ?",
    )
    .get(chatId).position;
  // A new message moves on from failed or interrupted runs: they are
  // dismissed rather than left waiting for a retry nobody will press.
  const dismissed = db
    .prepare(
      "UPDATE chat_runs SET status = 'cancelled', updated_at = ? WHERE chat_id = ? AND status IN ('failed', 'interrupted')",
    )
    .run(now, chatId);
  if (dismissed.changes > 0) {
    compactCancelledRunsForChat(db, chatId);
  }
  db.prepare(
    "INSERT INTO chat_runs (id, chat_id, position, status, request, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?, ?)",
  ).run(id, chatId, position, JSON.stringify(request), now, now);
  beginAttempt(db, id);
  return { id, duplicate: false };
};

// A queued attempt has no output, even when stopped before its first claim.
function beginAttempt(db, id) {
  db.prepare(`INSERT INTO run_attempts (run_id) VALUES (?)
    ON CONFLICT(run_id) DO UPDATE SET prompt_row = NULL, reply_row = NULL`).run(
    id,
  );
}

/** A transcript save and its run association commit together. */
export function recordRunMessage(db, { runId, chatId, role, rowId }) {
  if (role !== "user" && role !== "assistant") return;
  const column = role === "user" ? "prompt_row" : "reply_row";
  db.prepare(`UPDATE run_attempts SET ${column} = ? WHERE run_id = ?
    AND EXISTS (SELECT 1 FROM chat_runs WHERE id = run_id AND chat_id = ?)`).run(
    rowId,
    runId,
    chatId,
  );
}

/** Reads only the latest attempt's answer, independent of transcript paging.
 * Receipts predating attempt tracking can identify only the original prompt. */
export function readRunReply(db, runId) {
  const attempt = db
    .prepare(`SELECT m.payload FROM run_attempts a
    LEFT JOIN chat_messages m ON m.id = a.reply_row AND m.role = 'assistant'
    WHERE a.run_id = ?`)
    .get(runId);
  const reply =
    attempt ??
    db
      .prepare(`SELECT answer.payload FROM chat_runs r
    JOIN chat_messages prompt ON prompt.chat_id = r.chat_id AND prompt.role = 'user'
      AND json_extract(prompt.payload, '$.id') = json_extract(r.request, '$.message.id')
    JOIN chat_messages answer ON answer.chat_id = prompt.chat_id
      AND answer.sort_order = prompt.sort_order + 1 AND answer.role = 'assistant'
    WHERE r.id = ? AND r.status <> 'queued' LIMIT 1`)
      .get(runId);
  if (!reply?.payload) return null;
  const { parts } = JSON.parse(reply.payload);
  if (!Array.isArray(parts)) return null;
  return (
    parts
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text.trim())
      .filter(Boolean)
      .join("\n\n") || null
  );
}

const claimRun = (db, { chatId }, now) => {
  const nextId = nextDispatchableRunId(db, chatId);
  if (!nextId) return null;
  // Queued before the upgrade, then resumed on this Host.
  db.prepare("INSERT OR IGNORE INTO run_attempts (run_id) VALUES (?)").run(
    nextId,
  );
  return row(
    db
      .prepare(
        "UPDATE chat_runs SET status = 'running', updated_at = ? WHERE id = ? RETURNING *",
      )
      .get(now, nextId),
  );
};

const setQueuePaused = (db, { type, chatId }, now) => {
  db.prepare(
    "INSERT INTO chat_queues (chat_id, paused) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET paused = excluded.paused",
  ).run(chatId, Number(type !== "resume"));
  if (type === "cancel-task") {
    // The transaction is the cutoff for this child. A claim whose receipt
    // is still in flight is already running here; its late status write
    // can only change a live row and therefore cannot put it back in line.
    const cancelled = db
      .prepare(
        `UPDATE chat_runs SET status = 'cancelled', updated_at = ?,
           error = CASE WHEN status IN (${live}) THEN 'Stopped.' ELSE NULL END
         WHERE chat_id = ? AND status IN ('queued', ${live})`,
      )
      .run(now, chatId);
    if (cancelled.changes > 0) compactCancelledRunsForChat(db, chatId);
  }
  return true;
};

const cancelRun = (db, { chatId, id }, now) => {
  // Queued work never starts; a failed or interrupted run is dismissed
  // instead of retried. The live turn is ended with Stop, not here.
  const cancelled = db
    .prepare(
      "UPDATE chat_runs SET status = 'cancelled', updated_at = ? WHERE chat_id = ? AND id = ? AND status IN ('queued', 'failed', 'interrupted')",
    )
    .run(now, chatId, id);
  if (cancelled.changes > 0) {
    compactSettledRunById(db, chatId, id);
  }
  return true;
};

// A run-specific stop may reach a claim before the scheduler has received
// it. The scheduler fences that claim before enqueueing this transaction.
// An already executing turn owns its final status until it settles.
const stopRun = (db, { chatId, id, executing }, now) => {
  if (executing) {
    const liveRun = db
      .prepare(
        `SELECT 1 FROM chat_runs WHERE chat_id = ? AND id = ? AND status IN (${live})`,
      )
      .get(chatId, id);
    if (liveRun) setQueuePaused(db, { type: "pause", chatId }, now);
    return !!liveRun;
  }
  const stopped = db
    .prepare(
      `UPDATE chat_runs SET status = 'cancelled', error = 'Stopped.', updated_at = ?
     WHERE chat_id = ? AND id = ? AND status IN ('queued', ${live})`,
    )
    .run(now, chatId, id);
  if (stopped.changes) compactSettledRunById(db, chatId, id);
  return !!stopped.changes;
};

const retryRun = (db, { chatId, id }, now) => {
  // Explicit consent to another attempt; never an automatic crash replay.
  const retried = db
    .prepare(
      "UPDATE chat_runs SET status = 'queued', error = NULL, updated_at = ? WHERE chat_id = ? AND id = ? AND status IN ('failed', 'interrupted')",
    )
    .run(now, chatId, id);
  if (retried.changes) beginAttempt(db, id);
  return true;
};

const updateRunStatus = (db, { chatId, id, status, error }, now) => {
  if (
    ![
      "queued",
      "running",
      "waiting",
      "completed",
      "interrupted",
      "failed",
      "cancelled",
    ].includes(status)
  )
    throw new Error("Invalid turn status.");
  const updated = db
    .prepare(
      `UPDATE chat_runs SET status = ?, error = ?, updated_at = ? WHERE chat_id = ? AND id = ? AND status IN (${live})`,
    )
    .run(status, error ?? null, now, chatId, id);
  if (
    updated.changes > 0 &&
    (status === "completed" || status === "cancelled")
  ) {
    compactSettledRunById(db, chatId, id);
  }
  if (updated.changes > 0 && (status === "failed" || status === "interrupted"))
    db.prepare("UPDATE chat_queues SET paused = 1 WHERE chat_id = ?").run(
      chatId,
    );
  return true;
};

const operations = {
  enqueue: enqueueRun,
  claim: claimRun,
  pause: setQueuePaused,
  resume: setQueuePaused,
  "cancel-task": setQueuePaused,
  cancel: cancelRun,
  "stop-run": stopRun,
  retry: retryRun,
  status: updateRunStatus,
  delegate: (db, { chatId, id, request }) =>
    enqueueDelegatedTask(db, { chatId, id, request }, (operation) =>
      mutateRunQueue(db, operation),
    ),
};

/**
 * Applies one Chat run queue operation within the state writer's transaction.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {any} operation
 */
export function mutateRunQueue(db, operation) {
  const { type, chatId } = operation;
  const now = new Date().toISOString();
  if (type === "recover") return recoverQueues(db, now);
  const chat = db
    .prepare("SELECT id, deleted_at FROM chats WHERE id = ?")
    .get(chatId);
  if (!chat || chat.deleted_at) {
    if (type === "claim") return null;
    // Stop/finalization must still reach a soft-deleted chat's running work.
    if (
      !["status", "pause", "cancel", "cancel-task", "stop-run"].includes(type)
    )
      throw new Error("Chat no longer exists.");
    if (!chat) return false;
  }

  if (typeof type !== "string" || !Object.hasOwn(operations, type))
    throw new Error("Unknown queue operation.");
  return operations[type](db, operation, now);
}

/**
 * A committed queue write also reports which queue snapshots to reload.
 * Only a change to the run shown in a parent's checklist affects that parent.
 */
export function writeRunQueue(db, operation) {
  const { chatId, type } = operation;
  const before = [
    "claim",
    "status",
    "enqueue",
    "cancel",
    "retry",
    "cancel-task",
    "stop-run",
  ].includes(type)
    ? readDelegatedRunStates(db, chatId)
    : [];
  const result = mutateRunQueue(db, operation);
  if (!chatId || !result) return { chatIds: [], result };

  const chatIds = new Set([chatId]);
  if (type === "delegate" && !result.duplicate) {
    chatIds.add(result.childChatId);
  }
  if (before.length > 0) {
    const previous = new Map(before.map((task) => [task.id, task]));
    for (const task of readDelegatedRunStates(db, chatId)) {
      const old = previous.get(task.id);
      if (old && (old.status !== task.status || old.error !== task.error)) {
        chatIds.add(task.parentChatId);
      }
    }
  }
  return { chatIds: [...chatIds], result };
}
