// The save worker's loop: the thread holding the one connection that writes
// a state database (save-queue.js). An owner's worker entry calls
// `serveStateWrites` with its write sets (host/catalog-save-worker.js);
// the queue sends the database and its migrations folder.
import { parentPort, workerData } from "node:worker_threads";
import { closeStateDatabase, openStateDatabase } from "./database.js";
import { combineStateWriteSets, runStateWrite } from "./state-writes.js";

/**
 * Answers the save queue's messages on this worker thread.
 * @param {import("./state-writes.js").StateWriteSet[]} sets
 */
export function serveStateWrites(sets) {
  if (!parentPort) {
    throw new Error("A save worker must be run as a worker thread.");
  }
  const port = parentPort;
  const { findRead, findWrite } = combineStateWriteSets(sets);
  const databasePath =
    typeof workerData?.databasePath === "string"
      ? workerData.databasePath
      : null;
  const migrationsFolder =
    typeof workerData?.migrationsFolder === "string"
      ? workerData.migrationsFolder
      : null;
  const database = () => openStateDatabase(databasePath, { migrationsFolder });

  /**
   * What the save queue sends. A new write is a row in a write set, not a
   * message here.
   */
  const controls = {
    write: ({ name, payload }) => {
      const write = findWrite(name);
      if (!write) throw new Error(`Unknown state write: ${String(name)}`);
      return runStateWrite(database(), write, payload);
    },
    read: ({ name, payload }) => {
      const read = findRead(name);
      if (!read) throw new Error(`Unknown state read: ${String(name)}`);
      return read(database(), payload);
    },
    open: () => {
      database();
      return true;
    },
    close: () => {
      closeStateDatabase();
      return true;
    },
  };

  port.on("message", (message) => {
    if (!message || typeof message !== "object") {
      return;
    }

    const { id, type } = message;
    const control = Object.hasOwn(controls, type) ? controls[type] : null;
    if (!control) {
      port.postMessage({
        id,
        ok: false,
        error: `Unknown message type: ${String(type)}`,
      });
      return;
    }

    try {
      port.postMessage({
        id,
        ok: true,
        result: control(message),
      });
    } catch (error) {
      port.postMessage({
        id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
