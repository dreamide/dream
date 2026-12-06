// The storage engine (@dream/host/storage): state databases opened and
// migrated from a migration folder, one save queue and worker per database
// that runs its owners' write sets, read pools, and the State lock. It
// names no table: the Host registers its catalog's writes and reads, a
// desktop its workspace's.
export {
  closeStateDatabase,
  openStateDatabase,
  openStateReader,
  runInTransaction,
  tableExists,
} from "./database.js";
export { createStateReadPool } from "./read-pool.js";
export { serveStateReads } from "./read-worker.js";
export { createStateSaveQueue } from "./save-queue.js";
export { serveStateWrites } from "./save-worker.js";
export {
  acquireStateLock,
  isStateLockHeld,
  readStateLockRecord,
  StateLockedError,
  stateLockPaths,
} from "./state-lock.js";
export { combineStateWriteSets, runStateWrite } from "./state-writes.js";

/** @typedef {import("./state-writes.js").StateWrite} StateWrite */
/** @typedef {import("./state-writes.js").StateWriteSet} StateWriteSet */
/** @typedef {import("./save-queue.js").StateWriter} StateWriter */
