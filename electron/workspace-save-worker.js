// The desktop's save worker: the storage engine's save loop, serving the
// workspace's write set and, for a workspace that shares the Host's state
// database, the Host's (workspace-state.js chooses which a queue accepts).
import { CATALOG_WRITE_SET } from "@dream/host/state";
import { serveStateWrites } from "@dream/host/storage";
import { workspaceWriteSet } from "./workspace-state.js";

serveStateWrites([workspaceWriteSet, CATALOG_WRITE_SET]);
