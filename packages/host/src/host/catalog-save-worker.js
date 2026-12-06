// The Host's save worker: the storage engine's save loop, serving the
// Host's write set (state-writes.js). The runtime bundles it as its own
// entry (scripts/build-runtime.mjs).
import { serveStateWrites } from "../storage/save-worker.js";
import { catalogWriteSet } from "./state-writes.js";

serveStateWrites([catalogWriteSet]);
