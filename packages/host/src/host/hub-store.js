// The Host's own writes for the Hub API (api/hub/operations.js) and for
// the chat work it finishes itself (chat-housekeeping.js), each one state
// write (state-writes.js) and so one transaction.
import {
  applyCatalogChanges,
  loadListedChat,
  UNTITLED_CHAT,
} from "./catalog-store.js";
import { writeRunQueue } from "./run-store.js";

export { UNTITLED_CHAT };

/**
 * Starts a run, creating what it runs in when that is new: its Project,
 * its chat, and the queued run, all or none. A Project that cannot be
 * created where it was asked (another one took the folder meanwhile) or a
 * chat that cannot (its Project is gone) fails the whole write.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{
 *   project?: Record<string, unknown> | null,
 *   chat?: Record<string, unknown> | null,
 *   run: { id: string, chatId: string, request: Record<string, unknown> },
 *   ownerTokenId?: string | null,
 * }} payload
 *   `ownerTokenId`: the App token starting it, whose new Project it is.
 */
export function startHubRun(
  database,
  { project = null, chat = null, run, ownerTokenId = null },
) {
  let applied = null;
  if (project || chat) {
    applied = applyCatalogChanges(
      database,
      { chats: chat ? [chat] : [], projects: project ? [project] : [] },
      new Date().toISOString(),
      { ownerTokenId },
    );
    if (project && !applied.projectIds.includes(String(project.id))) {
      throw new Error(
        applied.conflicts.length > 0
          ? "Another project already uses that folder."
          : "Unable to create the project.",
      );
    }
    if (chat && !applied.chatIds.includes(String(chat.id))) {
      throw new Error("Unable to create the chat.");
    }
  }
  const queue = writeRunQueue(database, {
    chatId: run.chatId,
    id: run.id,
    request: run.request,
    type: "enqueue",
  });
  return {
    chats: applied?.chats ?? [],
    ownedProjectIds: applied?.ownedProjectIds ?? [],
    projects: applied?.projects ?? [],
    queue,
  };
}

/**
 * The chat work the Host finishes itself: a generated title, written only
 * while the chat still has none (`title`), and the time its last turn
 * ended (`touch`), which marks a chat a schedule started as unread until
 * the user opens it (`seen`). Answers the chat as the catalog lists it once
 * changed, or null when nothing changed (a removed chat, a title someone
 * wrote).
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ type: "title", chatId: string, title: string }
 *   | { type: "touch", chatId: string, at?: string }
 *   | { type: "seen", chatId: string }} operation
 */
export function writeChatHousekeeping(database, operation) {
  const { chatId } = operation;
  let changes = 0;
  if (operation.type === "title") {
    const title = String(operation.title ?? "").trim();
    if (!title) return null;
    changes = database
      .prepare(
        "UPDATE chats SET title = ? WHERE id = ? AND title = ? AND deleted_at IS NULL",
      )
      .run(title, chatId, UNTITLED_CHAT).changes;
  } else if (operation.type === "touch") {
    changes = database
      .prepare(
        `UPDATE chats SET updated_at = ?,
          metadata = json_replace(metadata, '$.schedule.unread', json('true'))
        WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(operation.at ?? new Date().toISOString(), chatId).changes;
  } else if (operation.type === "seen") {
    changes = database
      .prepare(
        `UPDATE chats
        SET metadata = json_replace(metadata, '$.schedule.unread', json('false'))
        WHERE id = ? AND json_extract(metadata, '$.schedule.unread') = 1`,
      )
      .run(chatId).changes;
  } else {
    throw new Error("Unknown chat housekeeping.");
  }
  return changes > 0 ? loadListedChat(database, chatId) : null;
}
