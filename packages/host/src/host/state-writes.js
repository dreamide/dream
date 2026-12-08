// Every write to the Host's state database, by name: the write side of
// `catalogReads` (catalog-store.js), and the Host's write set for the
// storage engine. The save queue (storage/save-queue.js) takes a write by
// its name, in order with every other, and its worker
// (catalog-save-worker.js) runs it on the one connection that writes.
//
// A write is one row here. Each runs in a transaction of its own
// (`runStateWrite`), so the store functions it calls never open one. A
// write the queue may merge with the same write queued just before it says
// how (`coalesce`); every other write is a delta and runs as sent.
import { getPersistedStateDatabase } from "../persisted-state.js";
import { runStateWrite as runWrite } from "../storage/state-writes.js";
import { writeAppToken } from "./auth/app-token-store.js";
import { writeDeviceSession } from "./auth/session-store.js";
import { writeBotNotifications } from "./bot-notification-store.js";
import { writeBotRuns, writeBotSchedules } from "./bot-schedule-store.js";
import { writeBots } from "./bot-store.js";
import {
  applyCatalogChanges,
  loadChatMessages,
  saveChatMessages,
} from "./catalog-store.js";
import { writeHostSettings } from "./host-settings-store.js";
import { startHubRun, writeChatHousekeeping } from "./hub-store.js";
import { saveProviderSession } from "./provider-session-store.js";
import { writeRunQueue } from "./run-store.js";

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const saveStartIndex = (payload) =>
  Number.isInteger(payload?.fromIndex) && payload.fromIndex > 0
    ? payload.fromIndex
    : 0;

/**
 * One transcript save standing for `queued` followed by `next`, or null when
 * they cannot be one (different chats, a merge-only save, or `next` starting
 * past where `queued` ends). A save replaces its chat's transcript from
 * `fromIndex` on, so the later one wins from its own start and the queued
 * one keeps what it said before that.
 */
export const mergeTranscriptSaves = (queued, next) => {
  if (queued?.mergeOnly || next?.mergeOnly) return null;
  if (
    queued?.chatId !== next?.chatId ||
    !Array.isArray(queued?.messages) ||
    !Array.isArray(next?.messages)
  ) {
    return null;
  }
  const queuedStart = saveStartIndex(queued);
  const nextStart = saveStartIndex(next);
  if (nextStart <= queuedStart) return next;
  const kept = nextStart - queuedStart;
  if (kept > queued.messages.length) return null;
  return {
    ...next,
    fromIndex: queuedStart,
    messages: [...queued.messages.slice(0, kept), ...next.messages],
  };
};

/**
 * A chat's transcript from `fromIndex` on (catalog-store.js). A
 * `mergeOnly` save instead replaces only the messages it names, in place,
 * and is refused when one of them is no longer there.
 */
const saveTranscript = (
  database,
  { chatId, fromIndex, messages, mergeOnly = false } = {},
) => {
  if (mergeOnly) {
    const updates = new Map(messages.map((message) => [message.id, message]));
    const history = loadChatMessages(database, chatId);
    const ids = new Set(history.map((message) => message.id));
    if (messages.some((message) => !ids.has(message.id)))
      throw new Error(
        "History changed before saving. Reload the conversation.",
      );
    messages = history.map((message) => updates.get(message.id) ?? message);
    fromIndex = 0;
  }
  return saveChatMessages(
    database,
    chatId,
    messages,
    new Date().toISOString(),
    {
      fromIndex,
    },
  );
};

/** @type {Record<string, import("../storage/state-writes.js").StateWrite>} */
export const stateWrites = {
  /** A host catalog change set: projects and chats, as rows. */
  "catalog-changes": {
    run: (database, changes) => {
      // An App token's change, from the Hub (hub.js): its new
      // Projects are recorded as that token's.
      const { ownerTokenId = null, ...rest } = isRecord(changes) ? changes : {};
      return applyCatalogChanges(database, rest, new Date().toISOString(), {
        ownerTokenId: typeof ownerTokenId === "string" ? ownerTokenId : null,
      });
    },
  },
  /** A chat's transcript; adjacent saves of one chat are merged. */
  transcript: { coalesce: mergeTranscriptSaves, run: saveTranscript },
  /** A Chat run queue operation (run-store.js). */
  "run-queue": { run: writeRunQueue },
  /** A Hub run, with the Project and chat it creates (hub-store.js). */
  "hub-run": { run: startHubRun },
  /** A chat's generated title, or its last turn's end (hub-store.js). */
  "chat-housekeeping": { run: writeChatHousekeeping },
  /** A Bot's record, with its Project and initial chat (bot-store.js). */
  bots: { run: writeBots },
  /** A Bot schedule, or one firing of it (bot-schedule-store.js). */
  "bot-schedules": { run: writeBotSchedules },
  "bot-runs": { run: writeBotRuns },
  /** What a Bot told its user, read or shown (bot-notification-store.js). */
  "bot-notifications": { run: writeBotNotifications },
  /** Host settings and MCP server definitions (host-settings-store.js). */
  "host-settings": { run: writeHostSettings },
  /** A chat's provider session (provider-session-store.js). */
  "provider-session": { run: saveProviderSession },
  /** A paired device's session (auth/session-store.js). */
  "device-session": { run: writeDeviceSession },
  /** An App token (auth/app-token-store.js). */
  "app-token": { run: writeAppToken },
};

/**
 * The Host's write set: what its save queue accepts, and its worker entry
 * (catalog-save-worker.js) serves.
 * @type {import("../storage/state-writes.js").StateWriteSet}
 */
export const catalogWriteSet = Object.freeze({ writes: stateWrites });

/** The worker entry that serves `catalogWriteSet`. */
export const CATALOG_SAVE_WORKER = new URL(
  "./catalog-save-worker.js",
  import.meta.url,
);

/** The write named `name`, or null when there is none. */
export const findStateWrite = (name) =>
  typeof name === "string" && Object.hasOwn(stateWrites, name)
    ? stateWrites[name]
    : null;

/**
 * Runs one write on `database` in a transaction of its own: all of it, or
 * none of it when it throws.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {string} name
 * @param {unknown} payload
 */
export function runStateWrite(database, name, payload) {
  const write = findStateWrite(name);
  if (!write) throw new Error(`Unknown state write: ${String(name)}`);
  return runWrite(database, write, payload);
}

/**
 * Runs one write on this thread's connection to the state database: for
 * tests and tools that have no save queue. The app writes through the queue.
 * @param {string} name
 * @param {unknown} payload
 * @param {{ databasePath?: string }} [options]
 */
export const writeState = (name, payload, options = {}) =>
  runStateWrite(getPersistedStateDatabase(options), name, payload);

/**
 * A `StateWriter` (storage/save-queue.js) that writes on this thread, each
 * write at once: what tests hand a host catalog in place of the save queue.
 * @param {{ databasePath?: string }} [options]
 * @returns {import("../storage/save-queue.js").StateWriter}
 */
export const createInThreadStateWriter = (options = {}) => ({
  write: async (name, payload) => writeState(name, payload, options),
  ready: async () => getPersistedStateDatabase(options),
  settled: async () => true,
});
