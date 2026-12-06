// A read worker's loop: one of the threads that answer reads, each on a
// connection of its own that never writes (read-pool.js). An owner's
// worker entry calls `serveStateReads` with its reads
// (host/catalog-read-worker.js).
import { parentPort, workerData } from "node:worker_threads";
import { openStateReader } from "./database.js";

/**
 * Answers the read pool's messages on this worker thread.
 * @param {Record<string, (database: import("node:sqlite").DatabaseSync, payload: any) => unknown>} reads
 */
export function serveStateReads(reads) {
  if (!parentPort) {
    throw new Error("A read worker must be run as a worker thread.");
  }
  const port = parentPort;

  /** @type {import("node:sqlite").DatabaseSync | null} */
  let database = null;

  port.on("message", (message) => {
    if (!message || typeof message !== "object") {
      return;
    }

    const { id, payload, type } = message;

    try {
      if (type === "close") {
        database?.close();
        database = null;
        port.postMessage({ id, ok: true, result: true });
        return;
      }

      const read = Object.hasOwn(reads, type) ? reads[type] : null;
      if (!read) {
        throw new Error(`Unknown read: ${String(type)}`);
      }
      database ??= openStateReader(workerData?.databasePath);
      port.postMessage({ id, ok: true, result: read(database, payload) });
    } catch (error) {
      port.postMessage({
        id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
