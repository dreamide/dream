/**
 * Which client this is, and the platform services it runs on. Everything
 * that differs between the desktop app and a browser client (direct paired
 * origin or E2EE Dream Relay) is chosen here, once, rather than each caller
 * asking for `window.dream` or ambient relay globals:
 *
 *   desktop  the Electron preload's bridge: the launch token for the local
 *            API, the main process's workspace database, SSH/relay forwarding
 *   web      a browser page served by a paired host or by `@dream/relay`:
 *            direct origin uses session cookies and a shared IndexedDB;
 *            relay uses the E2EE tunnel adapter with a per-machine home route
 *            and per-machine IndexedDB so switching machines never collides
 *            pinned Host identities.
 *
 * There is no fake desktop bridge in the browser: code that needs a
 * desktop-only service gets `desktop: null` and does without.
 */

import {
  LOCAL_ROUTE,
  originRoute,
} from "@dream/desktop-shared/host-connections.js";
import type { DesktopApi, HostRoute } from "@/types/ide";
import { getDesktopApi } from "../electron";
import { hostApiPath, LOCAL_HOST_ID } from "../host-routing";
import type { HostSocketTransport } from "../host-socket";
import { webRelay } from "./relay-web";
import {
  createDesktopWorkspaceStorage,
  createIndexedDbWorkspaceStorage,
  type WorkspaceStorage,
} from "./workspace-storage";

export type ClientTransportMode = "desktop" | "paired-origin" | "relay";

/** Transport seam between Connection runtime and direct HTTP/WS vs Relay E2EE. */
export interface HostTransport {
  /** Whether this client can reach `hostId` over its active transport. */
  canReach(hostId: string): boolean;
  /** Resolves an `/api/...` path for `hostId` into the URL sent by `fetch`. */
  url(hostId: string, path: string): string;
  /** Sends a request to `hostId` over this transport. */
  fetch(
    hostId: string,
    input: RequestInfo | URL,
    init: RequestInit,
    fetchImpl?: typeof fetch,
  ): Promise<Response>;
  /** Opens a Host socket to `hostId` carrying the redeemed one-time `ticket`. */
  openSocket(hostId: string, path: string, ticket: string): HostSocketTransport;
}

export interface ClientPlatform {
  kind: "desktop" | "web";
  /** Explicit transport mode: desktop, paired-origin web, or relay (including while locked). */
  webMode: ClientTransportMode;
  /** How this client reaches its home host, the `local` connection. */
  homeRoute: HostRoute;
  /** What to call the home host in messages. */
  homeLabel: string;
  /** Where this client's own workspace lives. */
  workspace: WorkspaceStorage;
  /** The desktop bridge; null in a browser. */
  desktop: DesktopApi | null;
  /** Active transport adapter for HTTP/SSE and Host socket traffic. */
  transport: HostTransport;
  /**
   * Whether the connection runtime may probe the home host (`GET /api/remote/session`).
   * False on desktop (local process) and false while a web relay page is still
   * checking or locked (so SPA fallback HTML cannot falsely mark the host ready).
   */
  canProbeHome: boolean;
}

const toPath = (input: RequestInfo | URL): string =>
  typeof input === "string"
    ? input
    : input instanceof URL
      ? `${input.pathname}${input.search}`
      : input.url;

const assertApiPath = (path: string) => {
  if (!path.startsWith("/api/")) {
    throw new Error(`Not a host API path: ${path}`);
  }
};

const directWebSocketUrl = (
  urlPath: string,
  query: Record<string, string>,
): string => {
  const url = new URL(urlPath, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  for (const [name, value] of Object.entries(query)) {
    url.searchParams.set(name, value);
  }
  return url.href;
};

const desktopTransport: HostTransport = {
  canReach: () => true,
  url: (hostId, path) => hostApiPath(hostId, path),
  fetch: (_hostId, input, init, fetchImpl = (...args) => fetch(...args)) =>
    fetchImpl(input, { ...init, redirect: "error" }),
  openSocket: (hostId, path, ticket) => {
    assertApiPath(path);
    return new WebSocket(
      directWebSocketUrl(hostApiPath(hostId, path), { ticket }),
    ) as unknown as HostSocketTransport;
  },
};

const pairedOriginTransport: HostTransport = {
  canReach: (hostId) => hostId === LOCAL_HOST_ID,
  url: (_hostId, path) => path,
  fetch: (_hostId, input, init, fetchImpl = (...args) => fetch(...args)) =>
    fetchImpl(input, { ...init, redirect: "error" }),
  openSocket: (hostId, path, ticket) => {
    assertApiPath(path);
    if (hostId !== LOCAL_HOST_ID) {
      throw new Error(
        "This host can only be reached from the desktop app that added it.",
      );
    }
    return new WebSocket(
      directWebSocketUrl(path, { ticket }),
    ) as unknown as HostSocketTransport;
  },
};

const webRelayTransport: HostTransport = {
  canReach: (hostId) => webRelay.canReach(hostId),
  url: (_hostId, path) => path,
  fetch: (hostId, input, init) => webRelay.fetch(hostId, toPath(input), init),
  openSocket: (hostId, path, ticket) => {
    assertApiPath(path);
    return webRelay.openSocket(hostId, path, ticket);
  },
};

let desktopStorage: { api: DesktopApi; storage: WorkspaceStorage } | null =
  null;
const webStorageByKey = new Map<string, WorkspaceStorage>();

const getWebWorkspaceStorage = (machineId: string | null): WorkspaceStorage => {
  const key = machineId ? `dream-workspace:${machineId}` : "dream-workspace";
  let storage = webStorageByKey.get(key);
  if (!storage) {
    storage = createIndexedDbWorkspaceStorage({ databaseName: key });
    webStorageByKey.set(key, storage);
  }
  return storage;
};

/**
 * The platform this client runs on. Asked each time rather than fixed at
 * import: the development fixture page installs its bridge after modules
 * load, and a browser relay client selects its machine after unlocking.
 */
export const getClientPlatform = (): ClientPlatform => {
  const desktop = getDesktopApi();
  if (desktop) {
    if (desktopStorage?.api !== desktop) {
      desktopStorage = {
        api: desktop,
        storage: createDesktopWorkspaceStorage(desktop),
      };
    }
    return {
      canProbeHome: false,
      desktop,
      homeLabel: desktop.externalOrigin ?? "This computer",
      homeRoute: LOCAL_ROUTE as HostRoute,
      kind: "desktop",
      transport: desktopTransport,
      webMode: "desktop",
      workspace: desktopStorage.storage,
    };
  }

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const relaySnapshot = webRelay.getSnapshot();
  // A browser waits on the Relay adapter until bootstrap establishes
  // that this is a direct origin. A lock never changes transports.
  if (typeof window !== "undefined" && relaySnapshot.phase !== "unavailable") {
    const selected = webRelay.selectedMachine();
    const machineId =
      webRelay.workspaceMachineId() ?? relaySnapshot.selectedMachineId;
    const homeRoute: HostRoute = machineId
      ? {
          id: `relay:${machineId}`,
          kind: "relay",
          machineId,
          relayUrl: origin,
          ...(selected?.publicKey ? { publicKey: selected.publicKey } : {}),
          ...(selected?.fingerprint
            ? { fingerprint: selected.fingerprint }
            : {}),
        }
      : (originRoute(origin) as HostRoute);
    return {
      canProbeHome: webRelayTransport.canReach(LOCAL_HOST_ID),
      desktop: null,
      homeLabel:
        selected?.name ??
        (typeof window === "undefined" ? "This host" : window.location.host),
      homeRoute,
      kind: "web",
      transport: webRelayTransport,
      webMode: "relay",
      workspace: getWebWorkspaceStorage(machineId),
    };
  }

  return {
    // Only probe a direct paired-origin host once relay bootstrap confirmed
    // this origin is not a relay (`phase === "unavailable"`). While checking
    // or locked on a relay, never probe `/api/remote/session`.
    canProbeHome: relaySnapshot.phase === "unavailable",
    desktop: null,
    homeLabel:
      typeof window === "undefined" ? "This host" : window.location.host,
    homeRoute: originRoute(origin) as HostRoute,
    kind: "web",
    transport: pairedOriginTransport,
    webMode: "paired-origin",
    workspace: getWebWorkspaceStorage(null),
  };
};
