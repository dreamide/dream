// The Host's state database through the storage engine: a save queue that
// accepts the Host's writes (state-writes.js) and a read pool that serves
// its catalog's reads (catalog-store.js), both run by its own worker
// entries.
import { STATE_MIGRATIONS_FOLDER } from "../persisted-state.js";
import { createStateReadPool } from "../storage/read-pool.js";
import { createStateSaveQueue } from "../storage/save-queue.js";
import { CATALOG_READ_WORKER } from "./catalog-store.js";
import { CATALOG_SAVE_WORKER, catalogWriteSet } from "./state-writes.js";

/**
 * The one writer of the Host's state database at `databasePath`.
 * @param {{ databasePath: string }} options
 */
export const createCatalogSaveQueue = ({ databasePath }) =>
  createStateSaveQueue({
    databasePath,
    migrationsFolder: STATE_MIGRATIONS_FOLDER,
    worker: CATALOG_SAVE_WORKER,
    writeSets: [catalogWriteSet],
  });

/**
 * Reader threads for the Host's catalog at `databasePath`.
 * @param {{ databasePath: string, size?: number, whenReady?: () => Promise<unknown> }} options
 */
export const createCatalogReadPool = (options) =>
  createStateReadPool({ ...options, worker: CATALOG_READ_WORKER });
