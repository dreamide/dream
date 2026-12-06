// Write sets, for the storage engine: what a save queue (save-queue.js) may
// be asked to write, by name, and how its worker runs each one.
//
// A write set belongs to whoever owns the tables it writes: the Host's
// catalog (host/state-writes.js), a desktop's workspace. A queue is created
// with the sets it accepts, and its worker entry registers the same sets
// (save-worker.js), so the engine itself names no write and no table.

/**
 * @typedef {object} StateWrite
 * @property {(database: import("node:sqlite").DatabaseSync, payload: any) => unknown} run
 *   Applies the write; returns plain data the worker can post back.
 * @property {(queued: any, next: any) => any} [coalesce]
 *   One payload standing for the same write queued just before and this
 *   one, or null when they must run apart.
 */

/**
 * @typedef {object} StateWriteSet
 * @property {Record<string, StateWrite>} writes Each write, by name.
 * @property {Record<string, (database: import("node:sqlite").DatabaseSync, payload: any) => unknown>} [reads]
 *   Reads made on the writing connection, after every write queued before
 *   them (a reloaded window's workspace load).
 */

/**
 * The writes and reads of `sets` as one table, refusing a name two sets
 * both claim.
 * @param {StateWriteSet[]} sets
 */
export function combineStateWriteSets(sets) {
  /** @type {Record<string, StateWrite>} */
  const writes = {};
  /** @type {NonNullable<StateWriteSet["reads"]>} */
  const reads = {};
  for (const set of sets) {
    for (const [table, into] of [
      [set.writes ?? {}, writes],
      [set.reads ?? {}, reads],
    ]) {
      for (const [name, entry] of Object.entries(table)) {
        if (Object.hasOwn(into, name)) {
          throw new Error(`Two state write sets both name "${name}".`);
        }
        into[name] = entry;
      }
    }
  }
  return {
    /** The write named `name`, or null. */
    findWrite: (name) =>
      typeof name === "string" && Object.hasOwn(writes, name)
        ? writes[name]
        : null,
    /** The writer's read named `name`, or null. */
    findRead: (name) =>
      typeof name === "string" && Object.hasOwn(reads, name)
        ? reads[name]
        : null,
  };
}

/**
 * Runs `write` on `database` in a transaction of its own: all of it, or
 * none of it when it throws. The store functions a write calls never open
 * one themselves.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {StateWrite} write
 * @param {unknown} payload
 */
export function runStateWrite(database, write, payload) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = write.run(database, payload);
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
