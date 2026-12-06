// The Host's state database, for a desktop whose workspace is stored with
// the same migrations, and which shares the Host's file while its workspace
// could not move out: where the database is, its migrations, and the Host's
// write set and catalog reads. Light enough for a save worker to load.

export { catalogReads as CATALOG_READS } from "./host/catalog-store.js";
export { catalogWriteSet as CATALOG_WRITE_SET } from "./host/state-writes.js";
export {
  resolveStateDatabasePath,
  STATE_MIGRATIONS_FOLDER,
} from "./persisted-state.js";
