// Dream Relay HTTP + WebSocket server (single-owner, API-key authenticated).
//
// Provides:
//   - Single-owner API key auth (Bearer token for desktop/CLI/bespoke clients,
//     plus /relay/auth/unlock & /relay/auth/lock HttpOnly cookie exchange for browsers)
//   - Machine directory with live online status and per-machine revocation tokens
//   - Zero-knowledge E2EE WebSocket relay (/relay/ws/host, /relay/ws/client/:id)
//   - Real-time presence stream (/relay/ws/events)
//   - Optional static hosting of Dream's built web client (dist/)

import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import sirv from "sirv";
import { WebSocketServer } from "ws";
import { z } from "zod";
import { createRelayHub } from "./hub.js";
import { createRelayStore, sha256Hex } from "./store.js";

const SESSION_COOKIE = "dream_relay_session";
export const MIN_RELAY_KEY_LENGTH = 24;
const DEFAULT_RATE_LIMIT_MAX_FAILURES = 10;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_RATE_LIMIT_BUCKETS = 10_000;

const unlockSchema = z.object({
  key: z.string().min(1).max(500),
});

const registerMachineSchema = z.object({
  machineId: z.string().min(1).max(128),
  name: z.string().min(1).max(80),
  platform: z.string().min(1).max(40),
  publicKey: z.string().min(1).max(512),
  fingerprint: z.string().min(1).max(256),
  version: z.string().max(64).nullable().optional(),
});

const renameMachineSchema = z.object({
  name: z.string().min(1).max(80),
});

/**
 * Validates and normalizes `DREAM_RELAY_KEY`. Throws if missing, too short, or
 * containing control/whitespace characters.
 * @param {unknown} rawKey
 */
export function validateRelayKey(rawKey) {
  if (typeof rawKey !== "string") {
    throw new Error(
      `DREAM_RELAY_KEY is required (at least ${MIN_RELAY_KEY_LENGTH} characters).`,
    );
  }
  const key = rawKey.trim();
  if (key.length < MIN_RELAY_KEY_LENGTH) {
    throw new Error(
      `DREAM_RELAY_KEY must be at least ${MIN_RELAY_KEY_LENGTH} characters.`,
    );
  }
  if (/[\s\p{Cc}]/u.test(key)) {
    throw new Error(
      "DREAM_RELAY_KEY must not contain whitespace or control characters.",
    );
  }
  return key;
}

/** @param {string | undefined} cookieHeader @param {string} name */
const readCookie = (cookieHeader, name) => {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
};

/**
 * Extracts a Bearer token (RFC 7235 case-insensitive scheme).
 * @param {string | undefined} header
 */
const readBearer = (header) => {
  if (typeof header !== "string") return null;
  const match = header.match(/^bearer\s+(.+)$/i);
  return match ? match[1].trim() || null : null;
};

/** @param {string} token @param {boolean} secure */
const buildSessionCookie = (token, secure) => {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${90 * 24 * 60 * 60}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
};

const clearSessionCookie = (/** @type {boolean} */ secure) => {
  const parts = [
    `${SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
};

/** @param {string | undefined} protoHeader @param {string} urlString */
const isHttpsHeaderOrUrl = (protoHeader, urlString) => {
  if (protoHeader) {
    return protoHeader.split(",")[0].trim().toLowerCase() === "https";
  }
  return urlString.startsWith("https://");
};

/** @param {import("hono").Context} c */
const isSecureRequest = (c) =>
  isHttpsHeaderOrUrl(c.req.header("x-forwarded-proto"), c.req.url);

/**
 * Resolves the client IP key for rate limiting. Reads X-Forwarded-For only when
 * `trustProxy` is enabled; collapses IPv6 addresses to their /64 prefix.
 * @param {string | undefined} remoteAddress
 * @param {string | string[] | undefined} forwardedFor
 * @param {boolean} trustProxy
 */
const rateLimitKeyOf = (remoteAddress, forwardedFor, trustProxy) => {
  let raw = remoteAddress || "unknown";
  if (trustProxy && forwardedFor) {
    const header = Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor;
    const first = header?.split(",")[0]?.trim();
    if (first) raw = first;
  }
  const normalized = raw.replace(/^::ffff:/i, "");
  if (normalized.includes(":")) {
    const groups = normalized.split(":").slice(0, 4).join(":");
    return `v6:${groups}`;
  }
  return normalized;
};

/**
 * Simple bounded in-memory failure rate limiter keyed by client address.
 * Evicts expired or oldest buckets rather than clearing active lockouts.
 * @param {{ maxFailures?: number, windowMs?: number }} [options]
 */
function createFailureRateLimiter({
  maxFailures = DEFAULT_RATE_LIMIT_MAX_FAILURES,
  windowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
} = {}) {
  /** @type {Map<string, { count: number, resetAt: number }>} */
  const buckets = new Map();

  const pruneIfNeeded = (/** @type {number} */ now) => {
    if (buckets.size < MAX_RATE_LIMIT_BUCKETS) return;
    for (const [k, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(k);
    }
    while (buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  };

  return {
    isBlocked(/** @type {string} */ key) {
      const now = Date.now();
      const entry = buckets.get(key);
      if (!entry) return false;
      if (entry.resetAt <= now) {
        buckets.delete(key);
        return false;
      }
      return entry.count >= maxFailures;
    },
    recordFailure(/** @type {string} */ key) {
      const now = Date.now();
      pruneIfNeeded(now);
      const entry = buckets.get(key);
      if (!entry || entry.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
      } else {
        entry.count += 1;
      }
    },
  };
}

/**
 * Starts the Dream Relay server.
 *
 * @param {{
 *   relayKey: string,
 *   port?: number,
 *   host?: string,
 *   dbPath?: string,
 *   clientDir?: string | null,
 *   publicOrigin?: string | null,
 *   trustProxy?: boolean,
 *   allowLegacyMerge?: boolean,
 *   authRateLimit?: { maxFailures?: number, windowMs?: number },
 * }} options
 */
export async function startRelayServer(options) {
  const {
    relayKey,
    port = 4100,
    host = "127.0.0.1",
    dbPath = ":memory:",
    clientDir = null,
    publicOrigin = null,
    trustProxy = false,
    allowLegacyMerge = false,
    authRateLimit,
  } = options ?? {};

  const normalizedKey = validateRelayKey(relayKey);
  const keyHashHex = sha256Hex(normalizedKey);
  const expectedKeyDigest = Buffer.from(keyHashHex, "hex");
  const isValidRelayKey = (
    /** @type {string | null | undefined} */ candidate,
  ) => {
    if (typeof candidate !== "string" || !candidate) return false;
    return timingSafeEqual(
      Buffer.from(sha256Hex(candidate), "hex"),
      expectedKeyDigest,
    );
  };

  const limiter = createFailureRateLimiter(authRateLimit);
  const store = createRelayStore(dbPath, {
    keyHash: keyHashHex,
    allowLegacyMerge,
  });
  const hub = createRelayHub({
    onTouchMachine: (machineId) => store.touchMachine(machineId),
    listMachines: () => store.listMachines(),
  });

  const app = new Hono();

  const clientIpOf = (/** @type {import("hono").Context} */ c) =>
    rateLimitKeyOf(
      c.env?.incoming?.socket?.remoteAddress,
      c.req.header("x-forwarded-for"),
      trustProxy,
    );

  const parseJson = async (
    /** @type {import("hono").Context} */ c,
    /** @type {import("zod").ZodType} */ schema,
  ) => {
    let raw;
    try {
      raw = await c.req.json();
    } catch {
      return { error: c.json({ error: "Invalid JSON body." }, 400) };
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      return {
        error: c.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid request." },
          400,
        ),
      };
    }
    return { data: parsed.data };
  };

  /**
   * Checks Bearer key first (if Authorization header is present, never falls
   * back to cookie), else verifies the browser unlock cookie.
   * @param {string | undefined} authHeader
   * @param {string | undefined} cookieHeader
   */
  const verifyClientCredentials = (authHeader, cookieHeader) => {
    const bearer = readBearer(authHeader);
    if (authHeader !== undefined) {
      return {
        ok: isValidRelayKey(bearer),
        via: /** @type {const} */ ("bearer"),
      };
    }
    const cookie = readCookie(cookieHeader, SESSION_COOKIE);
    return {
      ok: Boolean(store.verifyBrowserSession(cookie)),
      via: /** @type {const} */ ("cookie"),
    };
  };

  /** @param {import("hono").Context} c */
  const requireAuth = (c) => {
    const ip = clientIpOf(c);
    const authHeader = c.req.header("authorization");
    if (authHeader !== undefined && limiter.isBlocked(ip)) {
      return c.json(
        { error: "Too many failed authentication attempts. Try again later." },
        429,
      );
    }
    const result = verifyClientCredentials(authHeader, c.req.header("cookie"));
    if (!result.ok) {
      if (result.via === "bearer") {
        limiter.recordFailure(ip);
      }
      return c.json({ error: "Invalid or missing relay API key." }, 401);
    }
    return null;
  };

  app.get("/relay/health", (c) => c.json({ ok: true, mode: "relay" }));

  // ── Auth ──────────────────────────────────────────────────────────────
  app.get("/relay/auth/status", (c) => {
    const ip = clientIpOf(c);
    const authHeader = c.req.header("authorization");
    if (authHeader !== undefined && limiter.isBlocked(ip)) {
      return c.json(
        { error: "Too many failed authentication attempts. Try again later." },
        429,
      );
    }
    const result = verifyClientCredentials(authHeader, c.req.header("cookie"));
    if (!result.ok && result.via === "bearer") {
      limiter.recordFailure(ip);
    }
    return c.json({ authenticated: result.ok });
  });

  app.post("/relay/auth/unlock", async (c) => {
    const ip = clientIpOf(c);
    if (limiter.isBlocked(ip)) {
      return c.json(
        { error: "Too many failed attempts. Try again in a minute." },
        429,
      );
    }
    const parsed = await parseJson(c, unlockSchema);
    if (parsed.error) return parsed.error;
    if (!isValidRelayKey(parsed.data.key.trim())) {
      limiter.recordFailure(ip);
      return c.json({ error: "Invalid relay API key." }, 401);
    }
    const session = store.createBrowserSession();
    c.header(
      "Set-Cookie",
      buildSessionCookie(session.token, isSecureRequest(c)),
    );
    return c.json({ ok: true });
  });

  app.post("/relay/auth/lock", (c) => {
    const cookie = readCookie(c.req.header("cookie"), SESSION_COOKIE);
    if (cookie) store.revokeBrowserSession(cookie);
    c.header("Set-Cookie", clearSessionCookie(isSecureRequest(c)));
    return c.json({ ok: true });
  });

  // ── Machines ──────────────────────────────────────────────────────────
  app.get("/relay/machines", (c) => {
    const denied = requireAuth(c);
    if (denied) return denied;
    const machines = store.listMachines().map((m) => ({
      ...m,
      online: hub.isMachineOnline(m.id),
    }));
    return c.json({ machines });
  });

  app.post("/relay/machines/register", async (c) => {
    const denied = requireAuth(c);
    if (denied) return denied;
    const parsed = await parseJson(c, registerMachineSchema);
    if (parsed.error) return parsed.error;
    const result = store.registerMachine(parsed.data);
    hub.disconnectMachine(result.machine.id);
    hub.notifyMachinesChanged();
    return c.json({
      machine: {
        ...result.machine,
        online: hub.isMachineOnline(result.machine.id),
      },
      machineToken: result.machineToken,
    });
  });

  app.patch("/relay/machines/:machineId", async (c) => {
    const denied = requireAuth(c);
    if (denied) return denied;
    const parsed = await parseJson(c, renameMachineSchema);
    if (parsed.error) return parsed.error;
    const updated = store.renameMachine(
      c.req.param("machineId"),
      parsed.data.name,
    );
    if (!updated) return c.json({ error: "Machine not found." }, 404);
    hub.notifyMachinesChanged();
    return c.json({
      machine: { ...updated, online: hub.isMachineOnline(updated.id) },
    });
  });

  app.delete("/relay/machines/:machineId", (c) => {
    const denied = requireAuth(c);
    if (denied) return denied;
    const machineId = c.req.param("machineId");
    const removed = store.deleteMachine(machineId);
    if (!removed) return c.json({ error: "Machine not found." }, 404);
    hub.disconnectMachine(machineId);
    hub.notifyMachinesChanged();
    return c.json({ ok: true });
  });

  // ── Static Web Client (Dream Vite build) ─────────────────────────────
  const resolvedClientDir =
    clientDir && existsSync(path.join(clientDir, "index.html"))
      ? path.resolve(clientDir)
      : null;
  const staticHandler = resolvedClientDir
    ? sirv(resolvedClientDir, { single: false, dev: false, etag: true })
    : null;
  const indexHtml = resolvedClientDir
    ? readFileSync(path.join(resolvedClientDir, "index.html"), "utf8")
    : null;

  if (staticHandler && indexHtml) {
    app.get("*", async (c) => {
      if (c.req.path.startsWith("/relay/")) {
        return c.json({ error: "Not found." }, 404);
      }
      // Serve static assets from dist/, else SPA fallback index.html.
      const filePath = path.join(
        resolvedClientDir,
        c.req.path.replace(/^\/+/, ""),
      );
      if (
        c.req.path !== "/" &&
        filePath.startsWith(resolvedClientDir) &&
        existsSync(filePath) &&
        !filePath.endsWith(path.sep)
      ) {
        return new Promise((resolve) => {
          const req = c.env?.incoming;
          const res = c.env?.outgoing;
          if (!req || !res) {
            resolve(c.html(indexHtml));
            return;
          }
          staticHandler(req, res, () => {
            resolve(c.html(indexHtml));
          });
        });
      }
      return c.html(indexHtml);
    });
  }

  // ── HTTP + WebSocket Server ──────────────────────────────────────────
  const wss = new WebSocketServer({ noServer: true });
  const server = serve({
    fetch: app.fetch,
    hostname: host,
    port,
  });

  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  const address = server.address();
  const actualPort =
    address && typeof address === "object" ? address.port : port;
  const origin = publicOrigin
    ? new URL(publicOrigin).origin
    : `http://${host}:${actualPort}`;

  const rejectUpgrade = (
    /** @type {import("node:stream").Duplex} */ socket,
    /** @type {number} */ status,
    /** @type {string} */ text,
  ) => {
    socket.write(
      `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
    );
    socket.destroy();
  };

  /**
   * Prevents cross-site WebSocket hijacking when authenticating via browser
   * cookie: requires Origin to match `publicOrigin` or the request Host.
   * @param {import("node:http").IncomingMessage} req
   */
  const isAllowedCookieWsOrigin = (req) => {
    const reqOrigin =
      typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (!reqOrigin) return false;
    let parsedOrigin;
    try {
      parsedOrigin = new URL(reqOrigin).origin;
    } catch {
      return false;
    }
    if (publicOrigin && parsedOrigin === origin) return true;
    const hostHeader =
      typeof req.headers.host === "string" ? req.headers.host.trim() : "";
    if (!hostHeader) return false;
    const protoHeader =
      typeof req.headers["x-forwarded-proto"] === "string"
        ? req.headers["x-forwarded-proto"]
        : undefined;
    const expectedScheme = isHttpsHeaderOrUrl(protoHeader, origin)
      ? "https"
      : "http";
    return parsedOrigin === `${expectedScheme}://${hostHeader}`;
  };

  /**
   * Authenticates a client WebSocket upgrade (`/relay/ws/events` or
   * `/relay/ws/client/:machineId`). Returns true if authorized.
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:stream").Duplex} socket
   */
  const authorizeClientUpgrade = (req, socket) => {
    const ip = rateLimitKeyOf(
      req.socket?.remoteAddress,
      req.headers["x-forwarded-for"],
      trustProxy,
    );
    const authHeader =
      typeof req.headers.authorization === "string"
        ? req.headers.authorization
        : undefined;
    if (authHeader !== undefined && limiter.isBlocked(ip)) {
      rejectUpgrade(socket, 429, "Too Many Requests");
      return false;
    }
    const auth = verifyClientCredentials(
      authHeader,
      typeof req.headers.cookie === "string" ? req.headers.cookie : undefined,
    );
    if (!auth.ok) {
      if (auth.via === "bearer") limiter.recordFailure(ip);
      rejectUpgrade(socket, 401, "Unauthorized");
      return false;
    }
    if (auth.via === "cookie" && !isAllowedCookieWsOrigin(req)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return false;
    }
    return true;
  };

  server.on("upgrade", (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url ?? "/", origin);
    } catch {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }

    // Host sockets authenticate with 256-bit per-machine tokens and stay
    // outside the client-key failure limiter so key brute-force or a revoked
    // host retrying can never lock out the owner or other hosts.
    if (url.pathname === "/relay/ws/host") {
      const token = readBearer(
        typeof req.headers.authorization === "string"
          ? req.headers.authorization
          : undefined,
      );
      const machine = store.verifyMachineToken(token);
      if (!machine) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        hub.attachHost({ machineId: machine.id, ws });
      });
      return;
    }

    if (url.pathname === "/relay/ws/events") {
      if (!authorizeClientUpgrade(req, socket)) return;
      wss.handleUpgrade(req, socket, head, (ws) => {
        hub.attachPresence({ ws });
      });
      return;
    }

    const clientMatch = url.pathname.match(/^\/relay\/ws\/client\/([^/]+)$/);
    if (clientMatch) {
      if (!authorizeClientUpgrade(req, socket)) return;
      let machineId;
      try {
        machineId = decodeURIComponent(clientMatch[1]);
      } catch {
        rejectUpgrade(socket, 400, "Bad Request");
        return;
      }
      const machine = store.getMachine(machineId);
      if (!machine) {
        rejectUpgrade(socket, 404, "Machine not found");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        hub.attachClient({ machineId: machine.id, ws });
      });
      return;
    }

    rejectUpgrade(socket, 404, "Not found");
  });

  return {
    port: actualPort,
    origin,
    wsOrigin: origin.replace(/^http/, "ws"),
    store,
    hub,
    async close() {
      hub.closeAll();
      wss.close();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
      store.close();
    },
  };
}
