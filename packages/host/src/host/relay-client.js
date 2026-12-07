// Host-side outbound E2EE relay client.
//
// Replaces inbound reverse proxies (Tailscale Serve / Cloudflare Tunnel) and
// manual pairing codes with one persistent outbound WebSocket to a Dream Relay.
// Every remote client establishes an X25519 + Ed25519 authenticated AES-256-GCM
// session directly with this host; decrypted HTTP/SSE requests dispatch straight
// into the host's Hono API app (no loopback port required) and tunneled
// host-socket channels bind directly into `hostSocket.connect`.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRelayHostSession } from "@dream/protocol/relay-mux.js";
import WebSocket from "ws";

const RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000];
const HEARTBEAT_MS = 25_000;

const DEFAULTS = Object.freeze({
  enabled: false,
  relayUrl: null,
  machineToken: null,
  machineName: null,
  userEmail: null,
  version: 2,
});

/** Normalizes an http(s) relay origin, or returns null. */
export const normalizeRelayUrl = (/** @type {unknown} */ value) => {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
};

const readSettings = (/** @type {string} */ file) => {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ...DEFAULTS };
    }
    const relayUrl = normalizeRelayUrl(raw.relayUrl);
    const machineToken =
      typeof raw.machineToken === "string" && raw.machineToken.trim()
        ? raw.machineToken.trim()
        : null;
    return {
      enabled: raw.enabled === true && Boolean(relayUrl && machineToken),
      relayUrl,
      machineToken,
      machineName:
        typeof raw.machineName === "string" && raw.machineName.trim()
          ? raw.machineName.trim()
          : null,
      userEmail:
        typeof raw.userEmail === "string" && raw.userEmail.trim()
          ? raw.userEmail.trim()
          : null,
      version: 2,
    };
  } catch {
    return { ...DEFAULTS };
  }
};

const writeSettings = (
  /** @type {string} */ file,
  /** @type {Record<string, unknown>} */ settings,
) => {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`, {
    mode: 0o600,
  });
  renameSync(temp, file);
};

/**
 * Creates the host's outbound E2EE relay remote-access controller.
 *
 * @param {{
 *   settingsFile: string,
 *   identity: { hostId: string, publicKey: string, fingerprint: string },
 *   privateKeyPem: string,
 *   getDescriptor: () => {
 *     hostId: string,
 *     fingerprint: string,
 *     publicKey: string,
 *     version: string | null,
 *     hostProtocolVersion: number,
 *     capabilities: readonly string[],
 *   },
 *   handleHttp: (request: Request, signal: AbortSignal) => Promise<Response>,
 *   handleSocket: (
 *     path: string,
 *     client: { send: (text: string) => void, close: (code?: number, reason?: string) => void },
 *   ) => { receive: (text: string) => void, close: () => void },
 *   now?: () => string,
 *   WebSocketImpl?: typeof WebSocket,
 * }} options
 */
export function createRelayRemoteAccess({
  settingsFile,
  identity,
  privateKeyPem,
  getDescriptor,
  handleHttp,
  handleSocket,
  now = () => new Date().toISOString(),
  WebSocketImpl = WebSocket,
}) {
  let settings = readSettings(settingsFile);
  /** @type {WebSocket | null} */
  let ws = null;
  let connected = false;
  let connecting = false;
  let closing = false;
  let attempt = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let retryTimer = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let heartbeatTimer = null;
  /** @type {{ code: string, message: string, url: string | null, refused?: boolean } | null} */
  let problem = null;
  /** @type {string | null} */
  let checkedAt = null;
  /** @type {Map<string, ReturnType<typeof createRelayHostSession>>} */
  const sessions = new Map();
  /** Resolvers waiting for the current connect attempt to settle. */
  /** @type {Array<() => void>} */
  let connectWaiters = [];

  const notifyConnectWaiters = () => {
    const waiters = connectWaiters;
    connectWaiters = [];
    for (const resolve of waiters) resolve();
  };

  const clearTimers = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const closeAllSessions = () => {
    for (const session of sessions.values()) {
      try {
        session.close();
      } catch {
        // Already closed.
      }
    }
    sessions.clear();
  };

  const teardownSocket = () => {
    clearTimers();
    connected = false;
    connecting = false;
    closeAllSessions();
    const current = ws;
    ws = null;
    if (current) {
      current.removeAllListeners();
      try {
        current.close(1000, "Disconnected");
      } catch {
        // Already closing.
      }
    }
    notifyConnectWaiters();
  };

  const save = (/** @type {Partial<typeof settings>} */ patch) => {
    settings = { ...settings, ...patch };
    writeSettings(settingsFile, settings);
  };

  const webUrlOf = () =>
    settings.relayUrl
      ? `${settings.relayUrl}/m/${encodeURIComponent(identity.hostId)}`
      : null;

  const status = () => {
    const configured = Boolean(settings.relayUrl && settings.machineToken);
    const enabled = settings.enabled && configured;
    const phase = !enabled
      ? "off"
      : connected
        ? "ready"
        : connecting
          ? "checking"
          : "notReady";
    const webUrl = webUrlOf();
    return {
      checkedAt,
      configured,
      enabled,
      httpsPort: 443,
      listening: connected,
      lockedBy: null,
      machineId: identity.hostId,
      machineName: settings.machineName ?? os.hostname(),
      mode: /** @type {const} */ ("relay"),
      origin: connected ? webUrl : null,
      phase,
      port: null,
      problem,
      ready: phase === "ready",
      relayUrl: settings.relayUrl,
      requestedOrigin: webUrl,
      address: webUrl,
      userEmail: settings.userEmail,
      webUrl,
    };
  };

  const scheduleRetry = () => {
    if (closing || !settings.enabled) return;
    if (retryTimer) return;
    const delay = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
    attempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!closing && settings.enabled) connectNow();
    }, delay);
    retryTimer.unref?.();
  };

  const connectNow = () => {
    teardownSocket();
    if (closing || !settings.enabled) return Promise.resolve(status());
    if (!settings.relayUrl || !settings.machineToken) {
      problem = {
        code: "needs-login",
        message: "Sign in to connect this machine to Dream Relay.",
        url: null,
      };
      checkedAt = now();
      return Promise.resolve(status());
    }

    connecting = true;
    problem = null;
    checkedAt = now();

    const wsBase = settings.relayUrl.replace(/^http/, "ws");
    const socket = new WebSocketImpl(`${wsBase}/relay/ws/host`, {
      headers: {
        authorization: `Bearer ${settings.machineToken}`,
      },
    });
    ws = socket;

    const settled = new Promise((resolve) => {
      connectWaiters.push(() => resolve(status()));
    });

    socket.on("open", () => {
      if (ws !== socket) return;
      connecting = false;
      connected = true;
      attempt = 0;
      problem = null;
      checkedAt = now();
      heartbeatTimer = setInterval(() => {
        if (ws === socket && socket.readyState === 1) {
          socket.send(JSON.stringify({ t: "ping", ts: Date.now() }));
        }
      }, HEARTBEAT_MS);
      heartbeatTimer.unref?.();
      notifyConnectWaiters();
    });

    socket.on("message", (raw) => {
      if (ws !== socket) return;
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg?.t === "client_open" && typeof msg.c === "string") {
        const connId = msg.c;
        sessions.get(connId)?.close();
        const session = createRelayHostSession({
          identity,
          privateKeyPem,
          descriptor: getDescriptor(),
          handleHttp,
          handleSocket,
          sendFrame: (frame) => {
            if (ws === socket && socket.readyState === 1) {
              socket.send(JSON.stringify({ t: "frame", c: connId, p: frame }));
            }
          },
          onClose: () => {
            sessions.delete(connId);
            if (ws === socket && socket.readyState === 1) {
              socket.send(JSON.stringify({ t: "client_close", c: connId }));
            }
          },
        });
        sessions.set(connId, session);
        return;
      }
      if (msg?.t === "frame" && typeof msg.c === "string" && msg.p) {
        sessions.get(msg.c)?.receiveFrame(msg.p);
        return;
      }
      if (msg?.t === "client_close" && typeof msg.c === "string") {
        const session = sessions.get(msg.c);
        sessions.delete(msg.c);
        session?.close();
      }
    });

    const handleDisconnect = (
      /** @type {number} */ code,
      /** @type {string} */ reason,
    ) => {
      if (ws !== socket) return;
      clearTimers();
      ws = null;
      connected = false;
      connecting = false;
      closeAllSessions();
      checkedAt = now();

      const revoked = code === 4401;
      if (revoked) {
        problem = {
          code: "needs-login",
          message:
            reason ||
            "This machine's relay connection was revoked. Sign in again.",
          url: null,
        };
        save({ enabled: false, machineToken: null });
      } else if (settings.enabled && !closing) {
        problem = {
          code: "unreachable",
          message:
            reason || `Could not reach Dream Relay at ${settings.relayUrl}.`,
          url: null,
        };
        scheduleRetry();
      }
      notifyConnectWaiters();
    };

    socket.once("close", (code, buf) => {
      handleDisconnect(code, buf ? buf.toString("utf8") : "");
    });
    socket.once("error", (err) => {
      handleDisconnect(
        1006,
        err instanceof Error ? err.message : "Relay connection error.",
      );
    });

    return settled;
  };

  return {
    status,

    /** Applies saved relay settings on host startup. */
    async start() {
      closing = false;
      if (!settings.enabled) return status();
      return connectNow();
    },

    /** Re-attempts connecting to the relay immediately. */
    async refresh() {
      attempt = 0;
      if (!settings.enabled) return status();
      return connectNow();
    },

    /**
     * Enables outbound relay access (optionally updating relayUrl / machineToken).
     * @param {{
     *   relayUrl?: string,
     *   machineToken?: string,
     *   machineName?: string,
     *   userEmail?: string,
     * }} [options]
     */
    async enable(options = {}) {
      const nextRelayUrl =
        options.relayUrl !== undefined
          ? normalizeRelayUrl(options.relayUrl)
          : settings.relayUrl;
      const nextToken =
        typeof options.machineToken === "string" && options.machineToken.trim()
          ? options.machineToken.trim()
          : settings.machineToken;
      if (!nextRelayUrl || !nextToken) {
        problem = {
          code: "needs-login",
          message: "Sign in to enable remote access through Dream Relay.",
          url: null,
          refused: true,
        };
        return status();
      }
      closing = false;
      attempt = 0;
      save({
        enabled: true,
        relayUrl: nextRelayUrl,
        machineToken: nextToken,
        machineName:
          typeof options.machineName === "string" && options.machineName.trim()
            ? options.machineName.trim()
            : (settings.machineName ?? os.hostname()),
        userEmail:
          typeof options.userEmail === "string" && options.userEmail.trim()
            ? options.userEmail.trim()
            : settings.userEmail,
      });
      return connectNow();
    },

    /** Turns off remote access and immediately disconnects all remote clients. */
    async disable() {
      save({ enabled: false });
      problem = null;
      checkedAt = now();
      teardownSocket();
      return status();
    },

    /** Clears saved credentials and disables remote access (on sign-out). */
    async logout() {
      save({
        enabled: false,
        machineToken: null,
        userEmail: null,
      });
      problem = null;
      checkedAt = now();
      teardownSocket();
      return status();
    },

    /** Stops the relay client during host shutdown without changing saved config. */
    async close() {
      closing = true;
      teardownSocket();
    },
  };
}
