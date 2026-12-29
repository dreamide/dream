// Documents live in the state database, outside the transcript. The turn can
// display one immediately, before its next (paced) assistant message save.
import { decodeHtmlRender } from "@dream/protocol/html-render.js";

export function writeHtmlDocument(database, { chatId, attachmentId, html }) {
  database
    .prepare(
      "INSERT INTO html_documents (chat_id, attachment_id, html) VALUES (?, ?, ?)",
    )
    .run(chatId, attachmentId, html);
}

export function readHtmlDocument(database, { chatId, attachmentId }) {
  return database
    .prepare(
      "SELECT html FROM html_documents WHERE chat_id = ? AND attachment_id = ?",
    )
    .get(chatId, attachmentId);
}

// Called after settlement, and once before accepting turns after a crash.
export function discardPendingHtml(database, { chatId } = {}) {
  if (chatId === undefined) {
    database.exec("DELETE FROM html_documents WHERE message_row IS NULL");
  } else {
    database
      .prepare(
        "DELETE FROM html_documents WHERE chat_id = ? AND message_row IS NULL",
      )
      .run(chatId);
  }
}

// A branch copies only documents already attached to the corresponding
// source message, within the saved branch boundary. Never look up by id alone.
function copyBranchDocument(
  database,
  source,
  index,
  messageId,
  row,
  chatId,
  id,
) {
  database
    .prepare(`
    INSERT INTO html_documents (chat_id, attachment_id, message_row, html)
    SELECT ?, d.attachment_id, ?, d.html FROM html_documents d
    JOIN chat_messages m ON m.id = d.message_row AND m.chat_id = d.chat_id
    WHERE d.chat_id = ? AND d.attachment_id = ?
      AND m.sort_order = ? AND json_extract(m.payload, '$.id') = ?
      AND EXISTS (
        SELECT 1 FROM chat_messages boundary WHERE boundary.chat_id = d.chat_id
        AND boundary.sort_order >= m.sort_order
        AND json_extract(boundary.payload, '$.id') = ?
      )
    ON CONFLICT DO NOTHING
  `)
    .run(chatId, row, source.chatId, id, index, messageId, source.messageId);
}

/** Tie publication and reclamation to the transcript transaction. Deleting
 * the message or purging the chat then cascades through the foreign keys. */
export function saveMessageDocuments(
  database,
  { chatId, row, message, index, source, replacing },
) {
  const kept = new Set();
  if (message.role === "assistant" && Array.isArray(message.parts)) {
    for (const part of message.parts) {
      const reference = decodeHtmlRender(part);
      if (!reference) continue;
      const id = reference.attachmentId;
      kept.add(id);
      if (source) {
        copyBranchDocument(
          database,
          source,
          index,
          message.id,
          row,
          chatId,
          id,
        );
      }
      database
        .prepare(`
          UPDATE html_documents SET message_row = ?
          WHERE chat_id = ? AND attachment_id = ? AND message_row IS NULL
        `)
        .run(row, chatId, id);
    }
  }
  if (!replacing) return;
  const previous = database
    .prepare("SELECT attachment_id FROM html_documents WHERE message_row = ?")
    .all(row);
  for (const { attachment_id: id } of previous) {
    if (!kept.has(id))
      database
        .prepare(
          "DELETE FROM html_documents WHERE message_row = ? AND attachment_id = ?",
        )
        .run(row, id);
  }
}
