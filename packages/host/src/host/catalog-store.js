// The host catalog's rows: projects, chats and transcripts in the host's
// database. I/O only, on an open database handle; what a project or chat
// looks like is the shared codec's business (projectToCatalogRow,
// chatToRow, projectFromRow, chatFromRow).
//
// Writes are granular. A change names the projects and chats it upserts and
// the ids it removes, and nothing else is touched, so two clients editing
// different chats never erase each other's work. Projects are unique by
// path: an upsert whose path already belongs to another project is refused
// and reported as a conflict.

import {
  chatFromRow,
  chatToRow,
  projectFromRow,
  projectToCatalogRow,
} from "@dream/protocol/catalog-entries.js";
import {
  CHAT_KIND,
  FOLDER_KIND,
  isBuiltInKind,
  isProjectKind,
  projectKindOf,
} from "@dream/protocol/project-kinds.js";
import { readAppTokens } from "./auth/app-token-store.js";
import { readDeviceSessions } from "./auth/session-store.js";
import {
  readBotNotificationSummary,
  readBotNotifications,
} from "./bot-notification-store.js";
import {
  readBotRuns,
  readBotSchedule,
  readBotScheduleSummary,
  readBotSchedules,
  readDueBotSchedules,
  readNextBotScheduleTime,
  readQueuedBotRuns,
} from "./bot-schedule-store.js";
import {
  readBot,
  readBotByChat,
  readBotByProject,
  readBotChatIds,
  readBots,
} from "./bot-store.js";
import { readDelegatedTasks } from "./delegation-store.js";
import { readHostSettings } from "./host-settings-store.js";
import { readProviderSession } from "./provider-session-store.js";
import { nextDispatchableRunId, readRun, readRunQueue } from "./run-store.js";
import {
  readTranscriptPage,
  readTranscriptPageJson,
} from "./transcript-page.js";

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const toJson = (value) => JSON.stringify(value === undefined ? null : value);

const parseJson = (value, fallback) => {
  if (typeof value !== "string" || !value.trim()) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const idList = (value) =>
  Array.isArray(value)
    ? value.filter((id) => typeof id === "string" && id.trim())
    : [];

const placeholders = (values) => values.map(() => "?").join(", ");

/** The title a chat has until one is written for it. */
export const UNTITLED_CHAT = "New chat";

/** The most App data one Project or chat may hold, as JSON text in bytes. */
export const APP_DATA_MAX_BYTES = 64 * 1024;

/**
 * Stored App data with a writer's applied a key at a time: a key the
 * writer sends replaces that key, `null` removes it, and a key it omits is
 * left as it was. Null when the result would be larger than
 * APP_DATA_MAX_BYTES.
 * @param {unknown} stored
 * @param {unknown} written
 * @returns {Record<string, unknown> | null}
 */
const mergeAppData = (stored, written) => {
  const merged = { ...(isRecord(stored) ? stored : {}) };
  if (!isRecord(written)) return merged;
  for (const [key, value] of Object.entries(written)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return Buffer.byteLength(JSON.stringify(merged)) > APP_DATA_MAX_BYTES
    ? null
    : merged;
};

/**
 * A row's metadata as a writer leaves it: every key the writer sends
 * replaces the stored one, every key it does not know stays (a newer
 * client's, or another client's), and App data is merged a key at a time
 * (mergeAppData). `appRefused` when the App data would grow past its limit;
 * the stored App data is kept then.
 * @param {unknown} stored
 * @param {Record<string, unknown>} written
 */
const mergeMetadata = (stored, written) => {
  const before = isRecord(stored) ? stored : {};
  const { app: writtenApp, ...rest } = written;
  const app = mergeAppData(before.app, writtenApp);
  const { app: _storedApp, ...kept } = before;
  const nextApp = app ?? (isRecord(before.app) ? before.app : {});
  return {
    appRefused: app === null,
    metadata: {
      ...kept,
      ...rest,
      ...(Object.keys(nextApp).length > 0 ? { app: nextApp } : {}),
    },
  };
};

/**
 * The `standalone` record a write leaves on an existing Project: a kind is
 * fixed when the Project is made, so a write that would give it another
 * keeps the stored record. Only a standalone chat may become a folder the
 * user picked (turning a chat into a Project).
 * @param {unknown} stored the stored record
 * @param {unknown} written the writer's record
 */
const keptStandalone = (stored, written) => {
  const before = projectKindOf(stored);
  const after = projectKindOf(written);
  if (before === after) return written;
  if (before === CHAT_KIND && after === FOLDER_KIND) return written;
  return isRecord(stored) ? stored : null;
};

/** Whether a Project of `kind` may have a Managed folder of its kind's own. */
const hasKindFolder = (kind) => !isBuiltInKind(kind);

// Read the Host-owned parent for snapshots and events, including edits by older clients.
const parentChatColumn =
  "(SELECT parent_chat_id FROM delegated_tasks WHERE child_chat_id = chats.id) AS parent_chat_id";
const catalogChat = (row) =>
  chatFromRow({ ...row, metadata: parseJson(row.metadata, {}) });
/** A project row as the catalog shares it: no workspace fields. */
const catalogProject = (row) =>
  projectFromRow(
    { ...row, metadata: parseJson(row.metadata, {}) },
    { lastUsedAt: null, ui: undefined },
  );

/**
 * Every project and chat, raw (decodePersistedState repairs them). Chats
 * carry the live message count.
 * @param {import("node:sqlite").DatabaseSync} database
 */
export function loadCatalog(database) {
  const projects = database
    .prepare("SELECT * FROM projects ORDER BY created_at, id")
    .all()
    .map(catalogProject);
  const chats = database
    .prepare(
      `
        SELECT chats.*, COUNT(chat_messages.chat_id) AS message_count, ${parentChatColumn}
        FROM chats
        LEFT JOIN chat_messages ON chat_messages.chat_id = chats.id
        GROUP BY chats.id
        ORDER BY chats.created_at, chats.id
      `,
    )
    .all()
    .map(catalogChat);
  // Read with the projects and chats, so a Bot never arrives without its
  // Project or after it is gone.
  return { bots: readBots(database), chats, projects };
}

/**
 * Each Project's kind and each chat's Project, for the catalog channel's
 * index (catalog-view.js), without reading transcripts.
 * @param {import("node:sqlite").DatabaseSync} database
 * @returns {{ projects: { id: string, kind: string }[], chats: { id: string, projectId: string }[] }}
 */
export function loadCatalogIndex(database) {
  return {
    chats: database
      .prepare("SELECT id, project_id FROM chats")
      .all()
      .map((row) => ({
        id: String(row.id),
        projectId: String(row.project_id),
      })),
    projects: database
      .prepare(
        `SELECT projects.id, json_extract(projects.metadata, '$.standalone') AS standalone,
          project_owners.app_token_id AS owner
        FROM projects LEFT JOIN project_owners ON project_owners.project_id = projects.id`,
      )
      .all()
      .map((row) => ({
        id: String(row.id),
        kind: projectKindOf(parseJson(row.standalone, null)),
        owner: row.owner ? String(row.owner) : null,
      })),
  };
}

/**
 * One chat as the catalog lists it (its live message count included), or
 * null: what a change event carries for a chat the Host itself changed.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {string} chatId
 */
export function loadListedChat(database, chatId) {
  const row = database
    .prepare(
      `
        SELECT chats.*, COUNT(chat_messages.chat_id) AS message_count, ${parentChatColumn}
        FROM chats
        LEFT JOIN chat_messages ON chat_messages.chat_id = chats.id
        WHERE chats.id = ?
        GROUP BY chats.id
      `,
    )
    .get(chatId);
  return row ? catalogChat(row) : null;
}

/**
 * One chat, raw, or null.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {string} chatId
 */
export function loadChat(database, chatId) {
  const row = database
    .prepare(`SELECT *, ${parentChatColumn} FROM chats WHERE id = ? LIMIT 1`)
    .get(chatId);
  return row ? catalogChat(row) : null;
}

/**
 * @typedef {{
 *   projects?: unknown[],
 *   removedProjectIds?: unknown[],
 *   chats?: unknown[],
 *   removedChatIds?: unknown[],
 * }} CatalogChanges
 */

/**
 * The Managed folders a change set removes with their Projects, with their
 * current paths: a standalone chat Project's when the change removes it
 * together with every chat it has, and the Project of a kind of a client's
 * own whenever it removes it. Rows saved before Bots have a `standalone`
 * record with no kind: they are standalone chats too. Whether a path really
 * is a folder this Host made is the remover's check (chat-folders.js,
 * managed-folders.js); a Project at a folder the user picked is listed
 * here and left there.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {CatalogChanges} changes
 * @returns {{ id: string, path: string, kind: string }[]}
 */
const purgedManagedFolders = (database, changes) => {
  const projectIds = idList(changes.removedProjectIds);
  if (projectIds.length === 0) return [];
  const removedChatIds = new Set(idList(changes.removedChatIds));
  const chatsOf = database.prepare("SELECT id FROM chats WHERE project_id = ?");
  return database
    .prepare(
      `SELECT id, path, metadata FROM projects WHERE id IN (${placeholders(projectIds)})`,
    )
    .all(...projectIds)
    .flatMap((row) => {
      const kind = projectKindOf(parseJson(row.metadata, {}).standalone);
      const purged =
        (kind === CHAT_KIND &&
          chatsOf
            .all(row.id)
            .every((chat) => removedChatIds.has(String(chat.id)))) ||
        hasKindFolder(kind);
      return purged
        ? [{ id: String(row.id), kind, path: String(row.path) }]
        : [];
    });
};

/**
 * Applies one change set in one transaction. The caller owns the
 * transaction (persisted-state.js runs it).
 * A Bot's Project and home chat are the Bot's (host/bot-store.js): a
 * change set from a client keeps the Project where it is and as the Bot's,
 * keeps the home chat live and in it, and never removes either; only
 * `bots: true` (the Bot's own writes) may.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {CatalogChanges} changes
 * @param {string} now
 * @param {{ bots?: boolean, ownerTokenId?: string | null }} [options]
 *   `ownerTokenId`: the App token making this change; the Projects it
 *   creates are recorded as that token's (`ownedProjectIds`).
 * @returns {{
 *   projectIds: string[],
 *   ownedProjectIds: string[],
 *   chatIds: string[],
 *   chats: ReturnType<typeof chatFromRow>[],
 *   removedProjectIds: string[],
 *   removedChatIds: string[],
 *   projects: ReturnType<typeof projectFromRow>[],
 *   removedChatCheckpoints: { chatId: string, projectPath: string }[],
 *   removedChatFolders: string[],
 *   removedKindFolders: { id: string, kind: string, path: string }[],
 *   conflicts: { id: string, existingId: string, path: string }[],
 *   appDataRefused: string[],
 *   invalidKinds: string[],
 * }} what was applied, and the projects refused for a taken path;
 *   `projects` and `chats` as stored, once merged with what was there;
 *   `removedChatFolders` are the folders of the standalone chat Projects it
 *   purged: removed together with every chat they had, at the paths they
 *   had before this change; `removedKindFolders` the folders of removed
 *   Projects of a client's kind; `removedChatCheckpoints` each removed
 *   chat (by id, or with its Project) and its Project's folder, which
 *   names where its checkpoints are kept;
 *   `appDataRefused` the Projects and chats
 *   whose App data write was refused for its size (the rest of their
 *   write applied); `invalidKinds` the Projects refused for a
 *   `standalone.kind` that is not a kind
 */
export function applyCatalogChanges(
  database,
  changes,
  now,
  { bots: ownBotWrite = false, ownerTokenId = null } = {},
) {
  const result = {
    appDataRefused: [],
    invalidKinds: [],
    chatIds: [],
    chats: [],
    conflicts: [],
    projectIds: [],
    projects: [],
    ownedProjectIds: [],
    removedChatCheckpoints: [],
    removedChatFolders: [],
    removedChatIds: [],
    removedKindFolders: [],
    removedProjectIds: [],
  };

  // A chat may arrive with (or move to) a project inserted later in this
  // same change; foreign keys are checked at commit.
  database.exec("PRAGMA defer_foreign_keys = ON");

  // A purged standalone chat's folder goes with it. Read before this change
  // writes anything, so the folder is the one the Project had, and only
  // when the change removes every chat it has: a chat another client added
  // or restored meanwhile keeps its folder.
  const purgedFolders = purgedManagedFolders(database, changes);

  const recordOwner = database.prepare(
    "INSERT OR IGNORE INTO project_owners (project_id, app_token_id, created_at) VALUES (?, ?, ?)",
  );
  const findByPath = database.prepare(
    "SELECT id FROM projects WHERE normalized_path = ? LIMIT 1",
  );
  const botProject = database.prepare(
    "SELECT projects.path, projects.metadata FROM bots JOIN projects ON projects.id = bots.project_id WHERE bots.project_id = ?",
  );
  const botHomeChat = database.prepare(
    "SELECT project_id FROM bots WHERE home_chat_id = ?",
  );
  const storedProject = database.prepare(
    "SELECT metadata FROM projects WHERE id = ?",
  );
  const upsertProject = database.prepare(
    `
      INSERT INTO projects (
        id, path, normalized_path, name, metadata, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        path = excluded.path,
        normalized_path = excluded.normalized_path,
        name = excluded.name,
        metadata = excluded.metadata,
        updated_at = excluded.updated_at
      RETURNING *
    `,
  );
  for (const project of Array.isArray(changes.projects)
    ? changes.projects
    : []) {
    if (!isRecord(project) || typeof project.id !== "string") continue;
    const owned = ownBotWrite ? null : botProject.get(project.id);
    const row = projectToCatalogRow(
      owned
        ? {
            ...project,
            path: owned.path,
            standalone: parseJson(owned.metadata, {}).standalone ?? null,
          }
        : project,
    );
    if (!row.id.trim() || !row.path) continue;
    // A kind is a kind (@dream/protocol/project-kinds.js); a record with none is a
    // standalone chat's, as rows saved before Bots are.
    const writtenKind = isRecord(row.metadata.standalone)
      ? row.metadata.standalone.kind
      : undefined;
    if (writtenKind !== undefined && !isProjectKind(writtenKind)) {
      result.invalidKinds.push(row.id);
      continue;
    }
    const owner = findByPath.get(row.normalizedPath);
    if (owner && owner.id !== row.id) {
      result.conflicts.push({
        existingId: owner.id,
        id: row.id,
        path: row.path,
      });
      continue;
    }
    const stored = storedProject.get(row.id);
    const before = stored ? parseJson(stored.metadata, {}) : {};
    const merged = mergeMetadata(
      before,
      stored
        ? {
            ...row.metadata,
            standalone: keptStandalone(
              before.standalone,
              row.metadata.standalone,
            ),
          }
        : row.metadata,
    );
    if (merged.appRefused) result.appDataRefused.push(row.id);
    const saved = upsertProject.get(
      row.id,
      row.path,
      row.normalizedPath,
      row.name,
      toJson(merged.metadata),
      now,
      now,
    );
    // A Project an App token made is that token's (host/auth/grants.js).
    if (!stored && ownerTokenId) {
      recordOwner.run(row.id, ownerTokenId, now);
      result.ownedProjectIds.push(row.id);
    }
    result.projects.push(catalogProject(saved));
    result.projectIds.push(row.id);
  }

  const projectExists = database.prepare(
    "SELECT 1 FROM projects WHERE id = ? LIMIT 1",
  );
  const storedChat = database.prepare(
    "SELECT metadata FROM chats WHERE id = ?",
  );
  // A chat sent back untitled keeps the title it has: a client may write
  // a whole chat it read before its Host titled it.
  const upsertChat = database.prepare(
    `
      INSERT INTO chats (
        id, project_id, title, metadata, created_at, updated_at, deleted_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        project_id = excluded.project_id,
        title = CASE WHEN excluded.title = '${UNTITLED_CHAT}'
          THEN chats.title ELSE excluded.title END,
        metadata = excluded.metadata,
        updated_at = excluded.updated_at,
        deleted_at = excluded.deleted_at
      RETURNING *, ${parentChatColumn}
    `,
  );
  for (const chat of Array.isArray(changes.chats) ? changes.chats : []) {
    if (!isRecord(chat) || typeof chat.id !== "string" || !chat.id.trim()) {
      continue;
    }
    const homeOf = ownBotWrite ? null : botHomeChat.get(chat.id);
    const row = chatToRow(
      homeOf
        ? { ...chat, deletedAt: null, projectId: homeOf.project_id }
        : chat,
    );
    if (
      typeof row.projectId !== "string" ||
      !projectExists.get(row.projectId)
    ) {
      continue;
    }
    const createdAt = row.createdAt ?? now;
    const merged = mergeMetadata(
      parseJson(storedChat.get(row.id)?.metadata, {}),
      row.metadata,
    );
    if (merged.appRefused) result.appDataRefused.push(row.id);
    const stored = upsertChat.get(
      row.id,
      row.projectId,
      row.title,
      toJson(merged.metadata),
      createdAt,
      row.updatedAt ?? createdAt,
      row.deletedAt,
    );
    result.chats.push(catalogChat(stored));
    result.chatIds.push(row.id);
  }

  const keptForBots = (ids, statement) =>
    ownBotWrite ? ids : ids.filter((id) => !statement.get(id));
  const removedChatIds = keptForBots(
    idList(changes.removedChatIds),
    botHomeChat,
  );
  if (removedChatIds.length > 0) {
    // Each removed chat's checkpoints live with its Project's folder: read
    // where that is before the rows go.
    result.removedChatCheckpoints = database
      .prepare(
        `SELECT chats.id AS chat_id, projects.path AS path FROM chats
        JOIN projects ON projects.id = chats.project_id
        WHERE chats.id IN (${placeholders(removedChatIds)})`,
      )
      .all(...removedChatIds)
      .map((row) => ({
        chatId: String(row.chat_id),
        projectPath: String(row.path),
      }));
    database
      .prepare(
        `DELETE FROM chats WHERE id IN (${placeholders(removedChatIds)})`,
      )
      .run(...removedChatIds);
    result.removedChatIds = removedChatIds;
  }

  // Removing a project removes its chats and transcripts with it.
  const removedProjectIds = keptForBots(
    idList(changes.removedProjectIds),
    botProject,
  );
  if (removedProjectIds.length > 0) {
    // Their chats' checkpoints, as for chats removed by id.
    result.removedChatCheckpoints.push(
      ...database
        .prepare(
          `SELECT chats.id AS chat_id, projects.path AS path FROM chats
          JOIN projects ON projects.id = chats.project_id
          WHERE projects.id IN (${placeholders(removedProjectIds)})`,
        )
        .all(...removedProjectIds)
        .map((row) => ({
          chatId: String(row.chat_id),
          projectPath: String(row.path),
        })),
    );
    database
      .prepare(
        `DELETE FROM projects WHERE id IN (${placeholders(removedProjectIds)})`,
      )
      .run(...removedProjectIds);
    result.removedProjectIds = removedProjectIds;
    const removed = new Set(removedProjectIds);
    const purged = purgedFolders.filter((row) => removed.has(row.id));
    result.removedChatFolders = purged
      .filter((row) => row.kind === CHAT_KIND)
      .map((row) => row.path);
    result.removedKindFolders = purged.filter((row) => row.kind !== CHAT_KIND);
  }

  return result;
}

/** What separates a message's text parts in `chat_message_text`. */
const TEXT_PART_SEPARATOR = "\u001f";

/**
 * The prose of a message: its text parts, not reasoning or tool traffic.
 * What transcript search reads (migration 0003 derives the same from
 * stored payloads).
 */
const messageTexts = (message) =>
  (Array.isArray(message.parts) ? message.parts : []).flatMap((part) =>
    isRecord(part) && part.type === "text" && typeof part.text === "string"
      ? [part.text]
      : [],
  );

/**
 * Replaces one chat's transcript from `fromIndex` on (all of it by default):
 * `messages[0]` becomes the message at `fromIndex`, and whatever the chat
 * held past the last of them goes. Messages before `fromIndex` are not
 * read or touched. Only rows that differ from what is stored are written,
 * so saving a transcript again costs what changed in it. Stored payloads
 * are never read back into JavaScript: a payload of another size has
 * changed, and one of the same size is compared inside SQLite, so a
 * message that grows to megabytes over a turn is not copied out again at
 * every step. Each written message's search text (`chat_message_text`)
 * is written beside it. False when the chat does not exist.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {string} chatId
 * @param {unknown[]} messages
 * @param {string} now
 * @param {{ fromIndex?: number }} [options]
 */
export function saveChatMessages(
  database,
  chatId,
  messages,
  now,
  { fromIndex = 0 } = {},
) {
  if (
    typeof chatId !== "string" ||
    !chatId.trim() ||
    !Array.isArray(messages)
  ) {
    return false;
  }
  if (
    !database.prepare("SELECT 1 FROM chats WHERE id = ? LIMIT 1").get(chatId)
  ) {
    return false;
  }

  const start = Number.isInteger(fromIndex) && fromIndex > 0 ? fromIndex : 0;
  // octet_length is read from the row's header: no payload is loaded.
  /** @type {Map<string, number>} stored row id → payload bytes, from `start` on */
  const stored = new Map(
    database
      .prepare(
        "SELECT id, octet_length(payload) AS bytes FROM chat_messages WHERE chat_id = ? AND sort_order >= ?",
      )
      .all(chatId, start)
      .map((row) => [row.id, row.bytes]),
  );
  const storedPayloadIs = database.prepare(
    "SELECT payload = ? AS same FROM chat_messages WHERE id = ?",
  );
  const saveText = database.prepare(
    `
      INSERT INTO chat_message_text (message_row, message_id, text)
      VALUES (?, ?, ?)
      ON CONFLICT(message_row) DO UPDATE SET
        message_id = excluded.message_id,
        text = excluded.text
    `,
  );
  const removeText = database.prepare(
    "DELETE FROM chat_message_text WHERE message_row = ?",
  );

  const upsertMessage = database.prepare(
    `
      INSERT INTO chat_messages (
        id, chat_id, role, sort_order, payload, metadata, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        chat_id = excluded.chat_id,
        role = excluded.role,
        sort_order = excluded.sort_order,
        payload = excluded.payload,
        metadata = excluded.metadata
    `,
  );
  messages.forEach((message, offset) => {
    if (!isRecord(message)) return;
    const index = start + offset;
    const messageId =
      typeof message.id === "string" && message.id.trim()
        ? message.id
        : `message-${index}`;
    // The row id names the chat and the position, and the payload carries
    // the role, so an equal payload under the same id is the same row.
    const persistedMessageId = `${chatId}:${index}:${messageId}`;
    const payload = toJson(message);
    const storedBytes = stored.get(persistedMessageId);
    stored.delete(persistedMessageId);
    if (
      storedBytes === Buffer.byteLength(payload) &&
      storedPayloadIs.get(payload, persistedMessageId)?.same === 1
    ) {
      return;
    }
    upsertMessage.run(
      persistedMessageId,
      chatId,
      typeof message.role === "string" ? message.role : "",
      index,
      payload,
      toJson({}),
      now,
    );
    const texts = messageTexts(message);
    if (texts.length > 0) {
      saveText.run(
        persistedMessageId,
        typeof message.id === "string" ? message.id : null,
        texts.join(TEXT_PART_SEPARATOR),
      );
    } else if (storedBytes !== undefined) {
      removeText.run(persistedMessageId);
    }
  });

  // What is left was stored from `start` on and is no longer in the
  // transcript. Its search text goes with it (a trigger).
  if (stored.size > 0) {
    const removeMessage = database.prepare(
      "DELETE FROM chat_messages WHERE id = ?",
    );
    for (const staleId of stored.keys()) removeMessage.run(staleId);
  }
  return true;
}

/**
 * One chat's transcript, in order.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {string} chatId
 */
export function loadChatMessages(database, chatId) {
  if (typeof chatId !== "string" || !chatId.trim()) return [];
  return database
    .prepare(
      "SELECT payload FROM chat_messages WHERE chat_id = ? ORDER BY sort_order, id",
    )
    .all(chatId)
    .flatMap((row) => {
      const payload = parseJson(row.payload, null);
      return isRecord(payload) ? [payload] : [];
    });
}

/**
 * Every chat id in the catalog, without touching chat_messages or row JSON.
 * @param {import("node:sqlite").DatabaseSync} database
 * @returns {string[]}
 */
export function loadChatIds(database) {
  return database
    .prepare("SELECT id FROM chats")
    .all()
    .map((row) => row.id);
}

/**
 * Every project path in the catalog, without touching chats or metadata JSON.
 * @param {import("node:sqlite").DatabaseSync} database
 * @returns {string[]}
 */
export function loadProjectPaths(database) {
  return database
    .prepare("SELECT path FROM projects")
    .all()
    .map((row) => row.path);
}

/**
 * One chat's transcript, in order, as the JSON text of an array: the
 * stored payloads joined, never re-serialized, so a reader on another
 * thread can hand it to a response as is. A payload that is not a JSON
 * object is left out, as `loadChatMessages` leaves it out.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {string} chatId
 */
export function loadChatMessagesJson(database, chatId) {
  if (typeof chatId !== "string" || !chatId.trim()) return "[]";
  // Rows are constrained by CHECK(json_valid(payload)), so a leading "{"
  // identifies JSON objects without parsing and discarding every payload.
  const payloads = database
    .prepare(
      "SELECT payload FROM chat_messages WHERE chat_id = ? ORDER BY sort_order, id",
    )
    .all(chatId)
    .flatMap((row) =>
      typeof row.payload === "string" && row.payload.trimStart().startsWith("{")
        ? [row.payload]
        : [],
    );
  return `[${payloads.join(",")}]`;
}

/**
 * The directory of a chat's project, or of a project, or null: the chat
 * wins when both are given and it names one.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ chatId?: unknown, projectId?: unknown }} ids
 */
export function resolveProjectPath(database, { chatId, projectId } = {}) {
  const normalizedChatId = typeof chatId === "string" ? chatId.trim() : "";
  const normalizedProjectId =
    typeof projectId === "string" ? projectId.trim() : "";
  const nonEmptyPath = (row) =>
    typeof row?.path === "string" && row.path.trim() ? row.path : null;

  if (normalizedChatId) {
    const path = nonEmptyPath(
      database
        .prepare(
          `
            SELECT projects.path AS path
            FROM chats
            INNER JOIN projects ON projects.id = chats.project_id
            WHERE chats.id = ?
            LIMIT 1
          `,
        )
        .get(normalizedChatId),
    );
    if (path) return path;
  }

  if (normalizedProjectId) {
    return nonEmptyPath(
      database
        .prepare("SELECT path FROM projects WHERE id = ? LIMIT 1")
        .get(normalizedProjectId),
    );
  }

  return null;
}

// ── Transcript search ─────────────────────────────────────────────────

const SEARCH_SNIPPET_BEFORE = 48;
const SEARCH_SNIPPET_AFTER = 160;
/** Rows read for one search; the newest chats come first. */
const SEARCH_ROW_LIMIT = 2000;

/** A LIKE pattern matching `value` anywhere, its wildcards taken literally. */
const likePatternFor = (value) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;

/** An FTS5 phrase matching `value` literally inside a trigram index. */
const ftsTrigramQueryFor = (value) => `"${value.replace(/"/g, '""')}"`;

/** Trigram indexes match substrings of at least 3 Unicode code points. */
const canUseFtsTrigram = (value) =>
  !value.includes("\0") && Array.from(value).length >= 3;

const collapse = (text) => text.replace(/\s+/g, " ");

/** The match with some of the text around it, or null without a match. */
const snippetOf = (text, needle) => {
  const index = text.toLowerCase().indexOf(needle);
  if (index < 0) return null;
  const start = Math.max(0, index - SEARCH_SNIPPET_BEFORE);
  const matchEnd = index + needle.length;
  const end = Math.min(text.length, matchEnd + SEARCH_SNIPPET_AFTER);
  return {
    after: `${collapse(text.slice(matchEnd, end)).trimEnd()}${end < text.length ? "…" : ""}`,
    before: `${start > 0 ? "…" : ""}${collapse(text.slice(start, index)).trimStart()}`,
    match: text.slice(index, matchEnd),
  };
};

/**
 * The chats whose transcript says `query` (case-insensitively, in a user or
 * assistant message's text), most recently updated first. Each carries its
 * latest matching message as a snippet and how many of its messages match.
 * `truncated` says the search stopped early, so older matches may be missing.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {string} query
 * @param {{ limit?: number }} [options] `limit`: the most chats to return
 * @returns {{
 *   results: {
 *     chatId: string,
 *     matchCount: number,
 *     messageId: string | null,
 *     role: string,
 *     snippet: { before: string, match: string, after: string },
 *   }[],
 *   truncated: boolean,
 * }}
 */
export function searchChatMessages(database, query, { limit = 50 } = {}) {
  const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (!needle) return { results: [], truncated: false };

  // Only the messages' prose is read (chat_message_text), never their
  // payloads. Queries of 3+ characters narrow rows via the trigram FTS5
  // index; shorter queries fall back to LIKE because trigrams require 3 code
  // points. Either way, each text part decides the final snippet so matches
  // never span across parts.
  const rows = canUseFtsTrigram(needle)
    ? database
        .prepare(
          `
            SELECT
              chat_messages.chat_id AS chat_id,
              chat_messages.role AS role,
              chat_message_text.message_id AS message_id,
              chat_message_text.text AS text
            FROM chat_message_text_fts
            INNER JOIN chat_message_text
              ON chat_message_text.rowid = chat_message_text_fts.rowid
            INNER JOIN chat_messages
              ON chat_messages.id = chat_message_text.message_row
            INNER JOIN chats ON chats.id = chat_messages.chat_id
            WHERE chat_message_text_fts MATCH ?
            ORDER BY chats.updated_at DESC, chats.id, chat_messages.sort_order DESC
            LIMIT ?
          `,
        )
        .all(ftsTrigramQueryFor(needle), SEARCH_ROW_LIMIT + 1)
    : database
        .prepare(
          `
            SELECT
              chat_messages.chat_id AS chat_id,
              chat_messages.role AS role,
              chat_message_text.message_id AS message_id,
              chat_message_text.text AS text
            FROM chat_message_text
            INNER JOIN chat_messages
              ON chat_messages.id = chat_message_text.message_row
            INNER JOIN chats ON chats.id = chat_messages.chat_id
            WHERE chat_message_text.text LIKE ? ESCAPE '\\'
            ORDER BY chats.updated_at DESC, chats.id, chat_messages.sort_order DESC
            LIMIT ?
          `,
        )
        .all(likePatternFor(needle), SEARCH_ROW_LIMIT + 1);

  let truncated = rows.length > SEARCH_ROW_LIMIT;
  /** @type {Map<string, any>} */
  const byChat = new Map();
  for (const row of rows.slice(0, SEARCH_ROW_LIMIT)) {
    let snippet = null;
    for (const text of row.text.split(TEXT_PART_SEPARATOR)) {
      snippet = snippetOf(text, needle);
      if (snippet) break;
    }
    if (!snippet) continue;

    const found = byChat.get(row.chat_id);
    if (found) {
      found.matchCount += 1;
      continue;
    }
    if (byChat.size >= limit) {
      truncated = true;
      break;
    }
    byChat.set(row.chat_id, {
      chatId: row.chat_id,
      matchCount: 1,
      messageId: typeof row.message_id === "string" ? row.message_id : null,
      role: typeof row.role === "string" ? row.role : "",
      snippet,
    });
  }
  return { results: [...byChat.values()], truncated };
}

/** The worker entry that serves `catalogReads` (storage/read-pool.js). */
export const CATALOG_READ_WORKER = new URL(
  "./catalog-read-worker.js",
  import.meta.url,
);

/**
 * The catalog's reads by name, each on a given connection: what a reader
 * thread answers (catalog-read-worker.js) and, in route tests, what
 * the catalog runs in its own thread. Each returns plain data a worker can
 * post back.
 * @type {Record<string, (database: import("node:sqlite").DatabaseSync, payload: any) => unknown>}
 */
export const catalogReads = {
  bots: (database) => readBots(database),
  bot: readBot,
  "bot-chat-ids": readBotChatIds,
  "bot-by-project": readBotByProject,
  "bot-by-chat": readBotByChat,
  "bot-schedules": readBotSchedules,
  "bot-schedule": readBotSchedule,
  "due-bot-schedules": readDueBotSchedules,
  "next-bot-schedule-time": (database) => readNextBotScheduleTime(database),
  "bot-schedule-summary": (database) => readBotScheduleSummary(database),
  "queued-bot-runs": (database) => readQueuedBotRuns(database),
  "bot-runs": readBotRuns,
  "bot-notifications": readBotNotifications,
  "bot-notification-summary": (database) =>
    readBotNotificationSummary(database),
  "chat-ids": (database) => loadChatIds(database),
  "device-sessions": (database) => readDeviceSessions(database),
  "app-tokens": (database) => readAppTokens(database),
  "project-paths": (database) => loadProjectPaths(database),
  "transcript-page": readTranscriptPage,
  "transcript-page-json": readTranscriptPageJson,
  "delegated-tasks": (database, { chatId }) =>
    readDelegatedTasks(database, chatId),
  "provider-session": readProviderSession,
  "run-queue": (database, { chatId }) => readRunQueue(database, chatId),
  "dispatchable-run": (database, { chatId }) =>
    Boolean(nextDispatchableRunId(database, chatId)),
  "delegated-chat-ids": (database, { chatId }) =>
    database
      .prepare(
        "SELECT child_chat_id FROM delegated_tasks WHERE parent_chat_id = ?",
      )
      .all(chatId)
      .map((row) => row.child_chat_id),
  catalog: (database) => loadCatalog(database),
  "catalog-index": (database) => loadCatalogIndex(database),
  chat: (database, { chatId }) => loadChat(database, chatId),
  project: (database, { projectId }) => {
    const row = database
      .prepare("SELECT * FROM projects WHERE id = ? LIMIT 1")
      .get(projectId);
    return row ? catalogProject(row) : null;
  },
  "host-settings": (database) => readHostSettings(database),
  run: (database, { runId }) => readRun(database, runId),
  // The messages a user sent in a chat, but for `except`.
  "chat-prompt-count": (database, { chatId, except = null }) =>
    database
      .prepare(
        "SELECT COUNT(*) AS count FROM chat_messages WHERE chat_id = ? AND role = 'user' AND id IS NOT ?",
      )
      .get(chatId, except).count,
  "project-path": (database, ids) => resolveProjectPath(database, ids),
  search: (database, { limit, query }) =>
    searchChatMessages(database, query, { limit }),
  transcript: (database, { chatId }) => loadChatMessages(database, chatId),
  "transcript-json": (database, { chatId }) =>
    loadChatMessagesJson(database, chatId),
};
