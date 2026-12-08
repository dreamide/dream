// Remote access, pairing and App tokens, as a Host reports them.

/**
 * The problems remote access reports (host/remote-access/). A client shows
 * its own words for a code it knows, and the host's English `message` for
 * any other.
 */
export type RemoteAccessProblemCode =
  // Tailscale (tailscale.js)
  | "not-installed"
  | "not-running"
  | "needs-login"
  | "needs-approval"
  | "https-disabled"
  | "port-taken"
  | "permission"
  // Cloudflare (remote-access.js; the user runs cloudflared)
  | "needs-origin"
  | "quick-tunnel"
  // Either route (remote-access.js)
  | "port-in-use"
  | "unreachable"
  | "failed";

export interface RemoteAccessProblem {
  code: RemoteAccessProblemCode | (string & {});
  message: string;
  url: string | null;
  /** Values the client's words for this code need (a port, an address). */
  params?: { detail?: string; origin?: string; port?: number };
  /**
   * An enable request that was refused and saved nothing. Older hosts never
   * send `params` or `refused`.
   */
  refused?: boolean;
}

/** Whether and how paired devices reach a host (host/remote-access/). */
export interface RemoteAccessStatus {
  enabled: boolean;
  /**
   * `relay`: outbound E2EE connection to a personal relay server.
   * `proxy`, `tailscale`, `cloudflare`: legacy modes kept in type union for compatibility.
   */
  mode: "relay" | "tailscale" | "cloudflare" | "proxy";
  /** Outbound relay server origin (e.g. `https://relay.example.com`). */
  relayUrl?: string | null;
  /** Registered machine name shown in the Machine Switcher. */
  machineName?: string | null;
  /** @deprecated Ignored; kept optional for protocol v2 compatibility. */
  userEmail?: string | null;
  /** Direct web URL to open this machine (`<relayUrl>/m/<hostId>`). */
  webUrl?: string | null;
  /** Host persistent identity id. */
  machineId?: string | null;
  /** With `proxy`: the flag or variable that set each part. */
  override?: { sources: Record<string, string> };
  cloudflare?: {
    /** The loopback port used when none is saved and it is free. */
    defaultPort: number;
    /**
     * The saved address, kept while another mode is active. Absent from a
     * host older than this field, and when the host's start options set it.
     */
    origin?: string | null;
  };
  /** The listener's loopback port. */
  port: number | null;
  httpsPort: number;
  listening: boolean;
  /** The public origin, only once a request through it reached this host. */
  origin: string | null;
  ready: boolean;
  /** The public address entered for a Cloudflare route. */
  requestedOrigin: string | null;
  /**
   * Whether the saved settings can be turned on as they are. Absent from a
   * host older than 2026-10-28 (a service the desktop attached to).
   */
  configured?: boolean;
  problem: RemoteAccessProblem | null;
  checkedAt: string | null;
  /**
   * Where it is: `notReady` is on and not reachable. This, `address` and
   * `lockedBy` are absent from a host older than 2026-11-17; read all
   * three with `readRemoteAccess` (@dream/protocol/remote-access-view.js).
   */
  phase?: "off" | "checking" | "ready" | "notReady";
  /** The address to show: verified when ready, else the one set up or saved. */
  address?: string | null;
  /** The start-up options that set it; null when Settings may change it. */
  lockedBy?: string[] | null;
}

/** A pairing just minted: a short code that works once. */
export interface RemotePairing {
  pairingId: string;
  code: string;
  expiresAt: string;
  scopes: string[];
}

/** A paired device's session (never its secret). */
export interface RemoteDeviceSession {
  id: string;
  deviceName: string;
  clientKind: "web" | "native";
  scopes: string[];
  grantedBy: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

/** How far an App token reaches: every Project, its own, or named ones. */
export type AppTokenReach =
  | { mode: "all" }
  | { mode: "own" }
  | { mode: "projects"; projectIds: string[] };

/** An App token as its host describes it (never its secret). */
export interface AppTokenRecord {
  id: string;
  name: string;
  scopes: string[];
  reach: AppTokenReach;
  ceiling: "ask" | "auto-accept-edits" | "full-access";
  origins: string[];
  grantedBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}
