// The Host's public entry (@dream/host): what a desktop that runs or
// attaches to a Host uses of it. The package's `exports` refuse every other
// path into it but `@dream/host/state` (state.js) and the storage engine,
// `@dream/host/storage` (storage/index.js).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/* global __DREAM_HOST_VERSION__ */

/**
 * This Host's version: its package's, or the one a runtime has built in.
 * A desktop pins the Host it ships by it.
 */
export const HOST_VERSION =
  typeof __DREAM_HOST_VERSION__ === "string"
    ? __DREAM_HOST_VERSION__
    : JSON.parse(
        readFileSync(new URL("../package.json", import.meta.url), "utf8"),
      ).version;

/** The `dream-host` command line, to run as Node (`ELECTRON_RUN_AS_NODE`). */
export const DREAM_HOST_CLI = fileURLToPath(
  new URL("./host/dream-host.js", import.meta.url),
);

export {
  createApiSessionToken,
  serveApp,
  startApiServer,
} from "./api/app.js";
export { setBrowserBridge } from "./api/browser-bridge.js";
export { registerBrowserToolCallRoutes } from "./api/browser-tool-call-routes.js";
export { createTurnRegistry } from "./api/chat/turn-registry.js";
export {
  isProxiedHostSocketPath,
  registerEndpointProxyRoutes,
  registerHostProxyRoutes,
} from "./api/host-proxy-routes.js";
export { HOST_SOCKET_PATH } from "./api/host-socket-routes.js";
export { registerRoute } from "./api/shared/register-route.js";
export { API_SESSION_TOKEN_HEADER } from "./api/shared/session-token.js";
export {
  ensureDaemon,
  probeDaemon,
  runDaemonCli,
  stopRunningDaemon,
} from "./host/daemon.js";
export { NO_PROCESS_SESSIONS } from "./host/home-host.js";
export { configureHostDataDirectory } from "./host/host-paths.js";
export {
  HOST_IDENTITY_FILE,
  hostIdentityFileFor,
  loadHostIdentity,
} from "./host/identity.js";
export { createHost } from "./host/index.js";
export {
  childHostHome,
  findRunningHost,
  setStartsWithDream,
  startLocalHost,
  startsWithDream,
  verifyPinnedLocalHost,
} from "./host/local.js";
export { getKindFolderRoot } from "./host/managed-folders.js";
export { hostOptionFlags } from "./host/options.js";
export {
  callLocalHostRoute,
  checkLocalHostRelay,
  disableLocalHostRelay,
  enableLocalHostRelay,
  readLocalHostInfo,
  readLocalHostRemoteAccess,
  registerHostWithRelay,
} from "./host/relay-control.js";
export {
  getHostHome,
  getRunDirectory,
  readHostRecord,
} from "./host/run-directory.js";
export { createVerifiedHttps, httpsOrigin } from "./host/verified-https.js";
export { stopChildProcess } from "./process-tree.js";
export {
  CATALOG_WRITE_SET,
  resolveStateDatabasePath,
  STATE_MIGRATIONS_FOLDER,
} from "./state.js";

/** @typedef {import("./host/home-host.js").HomeHost} HomeHost */
