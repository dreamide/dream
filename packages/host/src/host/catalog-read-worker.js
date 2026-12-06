// The Host's read worker: the storage engine's read loop, serving the
// catalog's reads (catalog-store.js). The runtime bundles it as its own
// entry (scripts/build-runtime.mjs).
import { serveStateReads } from "../storage/read-worker.js";
import { catalogReads } from "./catalog-store.js";

serveStateReads(catalogReads);
