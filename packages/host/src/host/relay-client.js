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
import { normalizeRelayUrl, parseRelayUrl } from "@dream/protocol/relay-url.js";
import WebSocket from "ws";

const RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000];
const HEARTBEAT_MS = 25_000;
const HANDSHAKE_TIMEOUT_MS = 15_000;

const DEFAULTS = Object.freeze({
  enabled: false,
  relayUrl: null,
  machineToken: null,
  machineName: null,
  version: 2,
});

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
  // One lifecycle mutation at a time so overlapping enable/disable/refresh/
  // logout/close calls never interleave or leave orphaned sockets behind.
  // Each new mutation increments `generation` immediately so any earlier queued
  // connect/retry bails out without opening a socket once superseded.
  let generation = 0;
  let queue = Promise.resolve();
  const serially = (work) => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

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
      current.on("error", () => {});
      try {
        if (current.readyState === WebSocketImpl.CONNECTING) {
          current.terminate();
        } else {
          current.close(1000, "Disconnected");
        }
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
      if (!closing && settings.enabled) {
        const op = generation;
        void serially(() => {
          if (
            op !== generation ||
            closing ||
            !settings.enabled ||
            connected ||
            connecting
          )
            return;
          return connectNow();
        });
      }
    }, delay);
    retryTimer.unref?.();
  };

  const connectNow = () => {
    teardownSocket();
    if (closing || !settings.enabled) return Promise.resolve(status());
    if (!settings.relayUrl || !settings.machineToken) {
      problem = {
        code: "needs-login",
        message:
          "Connect this host to a relay first (Settings > Connections, or `dream-host remote on --relay <url> --key <key>`).",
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
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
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
            "This host's relay connection was revoked. Re-register with your relay URL and API key.",
          url: null,
        };
        save({ enabled: false, machineToken: null });
      } else if (settings.enabled && !closing) {
        problem = {
          code: "unreachable",
          message: reason || `Could not reach relay at ${settings.relayUrl}.`,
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
    start: () => {
      const op = ++generation;
      return serially(() => {
        if (op !== generation) return status();
        closing = false;
        if (!settings.enabled) return status();
        return connectNow();
      });
    },

    /** Re-attempts connecting to the relay immediately. */
    refresh: () => {
      const op = ++generation;
      return serially(() => {
        if (op !== generation || closing) return status();
        attempt = 0;
        if (!settings.enabled) return status();
        return connectNow();
      });
    },

    /**
     * Enables outbound relay access (optionally updating relayUrl / machineToken).
     * @param {{
     *   relayUrl?: string,
     *   machineToken?: string,
     *   machineName?: string,
     * }} [options]
     */
    enable: (options = {}) => {
      const op = ++generation;
      return serially(() => {
        if (op !== generation || closing) return status();
        let nextRelayUrl = settings.relayUrl;
        if (options.relayUrl !== undefined) {
          const parsed = parseRelayUrl(options.relayUrl);
          if (!parsed.ok) {
            problem = {
              code: "invalid-relay-url",
              message: parsed.message,
              url: null,
              refused: true,
            };
            return status();
          }
          nextRelayUrl = parsed.origin;
        }
        const nextToken =
          typeof options.machineToken === "string" &&
          options.machineToken.trim()
            ? options.machineToken.trim()
            : settings.machineToken;
        if (!nextRelayUrl || !nextToken) {
          problem = {
            code: "needs-login",
            message:
              "Relay URL and machine token are required. Run `dream-host remote on --relay <url> --key <key>` or connect in Settings > Connections.",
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
            typeof options.machineName === "string" &&
            options.machineName.trim()
              ? options.machineName.trim()
              : (settings.machineName ?? os.hostname()),
        });
        return connectNow();
      });
    },

    /** Turns off remote access and immediately disconnects all remote clients. */
    disable: () => {
      generation += 1;
      // Unblock any pending connect attempt immediately before saving off.
      teardownSocket();
      return serially(() => {
        save({ enabled: false });
        problem = null;
        checkedAt = now();
        teardownSocket();
        return status();
      });
    },

    /** Clears saved credentials and disables remote access. */
    logout: () => {
      generation += 1;
      teardownSocket();
      return serially(() => {
        save({
          enabled: false,
          machineToken: null,
        });
        problem = null;
        checkedAt = now();
        teardownSocket();
        return status();
      });
    },

    /** Stops the relay client during host shutdown without changing saved config. */
    close: () => {
      closing = true;
      generation += 1;
      teardownSocket();
      return serially(() => {
        teardownSocket();
      });
    },
  };
}
